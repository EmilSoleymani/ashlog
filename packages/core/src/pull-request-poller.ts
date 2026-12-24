// The pull request poller (ADR 0006): ETag polling through each GitHub
// connection of every watched repo it reaches, open pull requests every 60
// seconds and recently closed ones every 5 minutes; one that leaves the open
// list is fetched on its own, so a merge shows within a minute. A longer x-poll-interval
// from GitHub stretches a repo's wait; rate limits make the client wait and
// retry. Each pull request that changed goes to syncPullRequest. With each open
// list the CI rollup and reviews of the open linked pull requests are read, and the
// list itself tells whether the connection works (github-health.ts). Repos with CI
// reporting on also have their CI read every 5 minutes (ci-failures.ts). It runs in
// the server process beside the sweeps (ADR 0011) and stops cleanly on shutdown.
// Every pass also lets write-back write what is still missing on GitHub
// (github-write-back.ts), for repos whose open list was last read without failing.
// An App connection whose webhooks arrive is only reconciled every 10 minutes:
// each delivery has the poller read what it is about at once.
import { and, eq, inArray, sql } from "drizzle-orm";
import { createCiReporter, reportsCi } from "./ci-failures.ts";
import { fetchCiRollup, forgetOldCommits, storeCiRollup } from "./ci-rollup.ts";
import type { Database } from "./db/index.ts";
import { githubConnections, pullRequests } from "./db/schema.ts";
import { createGitHubClient, type GitHubClient, GitHubError, githubApiUrl } from "./github.ts";
import { forgetInstallationToken, installationToken } from "./github-apps.ts";
import { type GitHubConnectionContext, writeBackToggles } from "./github-connections.ts";
import {
  BrokenCredential,
  type ConnectionRow,
  recordRepoFailed,
  recordRepoSynced,
  settleConnections,
  watchedByConnection,
} from "./github-health.ts";
import { type GitHubChange, onGitHubChange, webhooksArrive } from "./github-webhooks.ts";
import { createWriteBack } from "./github-write-back.ts";
import type { Notifier } from "./notifications.ts";
import { openLinkedHeads } from "./pull-request-rows.ts";
import { type GitHubPull, syncPullRequest } from "./pull-requests.ts";
import { fetchReviews, forgetOldReviews, storeReviews } from "./rework.ts";

export const OPEN_POLL_MS = 60_000;
export const CLOSED_POLL_MS = 5 * 60_000;
export const CI_REPORT_POLL_MS = 5 * 60_000;
/** Every list, through a connection whose webhooks arrive: GitHub never redelivers a failure. */
export const RECONCILE_POLL_MS = 10 * 60_000;
/** How often the poller looks for a repo that is due. */
export const POLL_TICK_MS = 10_000;
/** Pages of 100 open pull requests read per repo at most. */
const MAX_PAGES = 10;

type LinkedHead = ReturnType<typeof openLinkedHeads>[number];
const all = () => true;

export interface PollResult {
  /** owner/name of the lists that were asked for, `<repo> open`, `<repo> closed` or `<repo> CI`. */
  polled: string[];
  /** Pull requests stored, created or changed. */
  synced: number;
  /** CI rollups that changed. */
  ciChanged: number;
  /** Pull requests whose change requests changed. */
  reviewsChanged: number;
  /** CI failure issues filed and comments added to them. */
  ciReported: number;
  /** Back-link comments and commit statuses written to GitHub. */
  written: number;
  /** Lists that failed, and `<repo>#<number> CI`, `reviews`, `comments` or `statuses`, with why; the next due time still applies. */
  failed: { list: string; error: unknown }[];
}

export interface PullRequestPollerOptions {
  clock?: () => Date;
  /** How the GitHub client waits out rate limits; defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Told once when a connection starts failing, and when a CI failure issue opens. */
  notifier?: Notifier | undefined;
  /** Where write-back's links point: the issue at <publicUrl>/issues/<key>. */
  publicUrl?: string | undefined;
}

export interface PullRequestPoller {
  /** Polls every list that is due now. */
  poll: () => Promise<PollResult>;
  /**
   * Reads what a webhook delivery is about, now: a pull request with its CI and
   * reviews, or the CI of a commit. Nothing happens for a repo no board watches.
   */
  refresh: (change: GitHubChange) => Promise<PollResult>;
}

const emptyResult = (): PollResult => ({
  polled: [],
  synced: 0,
  ciChanged: 0,
  reviewsChanged: 0,
  ciReported: 0,
  written: 0,
  failed: [],
});

/** The numbers of a repo's pull requests that Ashlog last saw open or as a draft. */
function openNumbers(db: Database, repo: string): number[] {
  return db
    .select({ number: pullRequests.number })
    .from(pullRequests)
    .where(
      and(
        eq(sql`lower(${pullRequests.repo})`, repo.toLowerCase()),
        inArray(pullRequests.state, ["open", "draft"]),
      ),
    )
    .all()
    .map((r) => r.number);
}

/** Changes whenever the credential or install of a connection may have. */
const versionOf = (row: ConnectionRow) => `${row.updatedAt}:${row.installationId}`;

/** True when GitHub answered one of these statuses, and not over a rate limit. */
const isRefusal = (error: unknown, statuses: number[]) =>
  error instanceof GitHubError && !error.rateLimited && statuses.includes(error.githubStatus);

/** A poller over the database's connections; each `poll` does what is due. */
export function createPullRequestPoller(
  db: Database,
  ctx: GitHubConnectionContext,
  options: PullRequestPollerOptions = {},
): PullRequestPoller {
  const clock = options.clock ?? (() => new Date());
  const env = ctx.env ?? process.env;
  /** One client per connection, so ETags carry over; remade when the connection changes. */
  const clients = new Map<number, { version: string; client: GitHubClient }>();
  /** When each list was last asked for, whether that failed and the wait GitHub set, by askedKey. */
  const asked = new Map<string, { at: number; failed: boolean; wait: number }>();
  /** The CI reports a webhook delivery made due, by askedKey. */
  const ciArrived = new Set<string>();
  const ciReporter = createCiReporter(db, options.notifier);
  /** A list through a connection's current version: a replaced token or new install is tried at once. */
  const askedKey = (connection: ConnectionRow, list: string) =>
    `${connection.id}:${versionOf(connection)} ${list.toLowerCase()}`;
  /** The last piece of work on each repo (lowercase), so a slow, older read never lands on a newer one. */
  const tails = new Map<string, Promise<unknown>>();
  /** Refreshes that wait for their repo; the same one asked again joins it. */
  const waiting = new Map<string, Promise<PollResult>>();

  /** Runs `work` once everything before it on the repo has ended. */
  function inTurn<T>(repo: string, work: () => Promise<T>): Promise<T> {
    const key = repo.toLowerCase();
    const run = (tails.get(key) ?? Promise.resolve()).then(work);
    const tail = run
      .catch(() => undefined)
      .then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
    tails.set(key, tail);
    return run;
  }

  function credential(row: ConnectionRow): () => Promise<string> {
    return async () => {
      if (row.kind === "app") {
        openSecret(row.keyBox);
        try {
          return await installationToken(db, ctx, row.id, clock());
        } catch (error) {
          if (isRefusal(error, [401, 403, 404])) throw new BrokenCredential("app_uninstalled");
          throw error;
        }
      }
      if (!row.tokenEnv) return openSecret(row.tokenBox);
      const value = env[row.tokenEnv]?.trim();
      if (!value) throw new BrokenCredential("credential_unavailable");
      return value;
    };
  }

  function openSecret(sealed: string | null): string {
    try {
      return ctx.box.open(sealed ?? "");
    } catch {
      throw new BrokenCredential("credential_unavailable");
    }
  }

  function clientFor(row: ConnectionRow): GitHubClient {
    const version = versionOf(row);
    const held = clients.get(row.id);
    if (held?.version === version) return held.client;
    const client = createGitHubClient({
      credential: credential(row),
      baseUrl: ctx.apiUrl ?? githubApiUrl(env),
      now: () => clock().getTime(),
      // Read at each write, so a toggle turned off counts at once.
      writeBack: () => {
        const current = db
          .select()
          .from(githubConnections)
          .where(eq(githubConnections.id, row.id))
          .get();
        return current ? writeBackToggles(current) : { comments: false, statuses: false };
      },
      ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
    clients.set(row.id, { version, client });
    return client;
  }

  const writeBack = createWriteBack(db, ctx, { clock, clientFor, publicUrl: options.publicUrl });

  /** Stores a pull request; true when that created, changed or linked it. */
  function syncOne(repo: string, pull: GitHubPull): boolean {
    const result = syncPullRequest(db, repo, pull, clock());
    return result.created || result.changed.length > 0 || result.linked.length > 0;
  }

  async function pollList(
    client: GitHubClient,
    repo: string,
    which: "open" | "closed",
    onListed: () => void,
  ): Promise<{ synced: number; pollInterval: number }> {
    const query =
      which === "open"
        ? "state=open&per_page=100"
        : "state=closed&sort=updated&direction=desc&per_page=100";
    let synced = 0;
    let pollInterval = 0;
    let changed = false;
    const seen = new Set<number>();
    const sync = (pull: GitHubPull) => {
      if (syncOne(repo, pull)) synced++;
    };
    for (let page = 1; page <= (which === "open" ? MAX_PAGES : 1); page++) {
      const res = await client.get<GitHubPull[]>(`/repos/${repo}/pulls?${query}&page=${page}`);
      pollInterval = Math.max(pollInterval, Number(res.headers.get("x-poll-interval")) || 0);
      for (const pull of res.data) seen.add(pull.number);
      if (res.changed) {
        changed = true;
        for (const pull of res.data) sync(pull);
      }
      if (res.data.length < 100) break;
    }
    onListed();
    // A pull request Ashlog holds as open that left the open list was closed or
    // merged: ask for it now rather than wait for the closed list.
    if (which === "open" && changed && seen.size < MAX_PAGES * 100) {
      for (const number of openNumbers(db, repo).filter((n) => !seen.has(n))) {
        sync((await client.get<GitHubPull>(`/repos/${repo}/pulls/${number}`)).data);
      }
    }
    return { synced, pollInterval };
  }

  /** Reads the open list, which decides whether the connection works for the repo. */
  async function pollOpen(connection: ConnectionRow, repo: string) {
    let listed = false;
    const list = () =>
      pollList(clientFor(connection), repo, "open", () => {
        listed = true;
        recordRepoSynced(db, connection, repo, clock());
      });
    try {
      try {
        return await list();
      } catch (error) {
        // The held installation token may be older than a new install or permission.
        if (listed || connection.kind !== "app" || !isRefusal(error, [401, 403])) throw error;
        forgetInstallationToken(db, connection.id);
        return await list();
      }
    } catch (error) {
      if (!listed) recordRepoFailed(db, connection, repo, error, clock());
      throw error;
    }
  }

  /** Reads the CI of a repo's open linked pull requests, or of `only` those; one that fails does not stop the rest. */
  async function pollCi(
    connection: ConnectionRow,
    repo: string,
    result: PollResult,
    only?: (pull: LinkedHead) => boolean,
  ): Promise<number> {
    const client = clientFor(connection);
    const statusesOnly = connection.tokenType === "fine_grained";
    /** The pull requests at each head commit; two may share one, and it is read once. */
    const heads = new Map<string, { id: number; number: number }[]>();
    for (const { headSha, ...pull } of openLinkedHeads(db, repo).filter(only ?? all)) {
      heads.set(headSha, [...(heads.get(headSha) ?? []), pull]);
    }
    let longest = 0;
    for (const [sha, pulls] of heads) {
      try {
        const { rollup, pollInterval } = await fetchCiRollup(client, repo, sha, statusesOnly);
        longest = Math.max(longest, pollInterval);
        for (const { id } of pulls) if (storeCiRollup(db, id, sha, rollup)) result.ciChanged++;
      } catch (error) {
        for (const { number } of pulls) {
          result.failed.push({ list: `${repo}#${number} CI`, error });
        }
      }
    }
    if (!only) forgetOldCommits(client, repo, [...heads.keys(), ...ciReporter.followed(repo)]);
    return longest;
  }

  /** Reads the reviews of a repo's open linked pull requests, or of `only` those; one that fails does not stop the rest. */
  async function pollReviews(
    connection: ConnectionRow,
    repo: string,
    result: PollResult,
    only?: (pull: LinkedHead) => boolean,
  ): Promise<number> {
    const client = clientFor(connection);
    const pulls = openLinkedHeads(db, repo).filter(only ?? all);
    let longest = 0;
    for (const { id, number } of pulls) {
      try {
        const { pollInterval, ...reviews } = await fetchReviews(client, repo, number);
        longest = Math.max(longest, pollInterval);
        if (storeReviews(db, id, reviews)) result.reviewsChanged++;
      } catch (error) {
        result.failed.push({ list: `${repo}#${number} reviews`, error });
      }
    }
    if (!only) {
      forgetOldReviews(
        client,
        repo,
        pulls.map((p) => p.number),
      );
    }
    return longest;
  }

  /** Polls one of a repo's lists when it is due. */
  async function pollDue(
    connection: ConnectionRow,
    repo: string,
    which: "open" | "closed",
    result: PollResult,
  ): Promise<void> {
    const list = `${repo} ${which}`;
    const key = askedKey(connection, list);
    const now = clock().getTime();
    const last = asked.get(key);
    const usual = which === "open" ? OPEN_POLL_MS : CLOSED_POLL_MS;
    // A reconcile that failed is tried again at the usual pace.
    const every = webhooksArrive(connection) && !last?.failed ? RECONCILE_POLL_MS : usual;
    if (last && now < last.at + Math.max(every, last.wait)) return;
    asked.set(key, { at: now, failed: true, wait: 0 });
    result.polled.push(list);
    try {
      const { synced, pollInterval } =
        which === "open"
          ? await pollOpen(connection, repo)
          : await pollList(clientFor(connection), repo, which, () => {});
      result.synced += synced;
      const intervals = [pollInterval];
      if (which === "open") {
        intervals.push(await pollCi(connection, repo, result));
        intervals.push(await pollReviews(connection, repo, result));
      }
      asked.set(key, { at: now, failed: false, wait: Math.max(...intervals) * 1000 });
    } catch (error) {
      result.failed.push({ list, error });
    }
  }

  /** Files a repo's CI failures, when a board has CI reporting on for it and it is due. */
  async function pollCiReport(
    connection: ConnectionRow,
    repo: string,
    result: PollResult,
  ): Promise<void> {
    const list = `${repo} CI`;
    const key = askedKey(connection, list);
    const now = clock();
    const at = now.getTime();
    const last = asked.get(key);
    const reconciled = webhooksArrive(connection) && !last?.failed;
    const every = ciArrived.has(key) ? 0 : reconciled ? RECONCILE_POLL_MS : CI_REPORT_POLL_MS;
    if (!reportsCi(db, repo) || (last && at < last.at + Math.max(every, last.wait))) return;
    ciArrived.delete(key);
    asked.set(key, { at, failed: true, wait: 0 });
    result.polled.push(list);
    try {
      const statusesOnly = connection.tokenType === "fine_grained";
      const report = await ciReporter.report(clientFor(connection), repo, statusesOnly, now);
      result.ciReported += report.changed;
      for (const { what, error } of report.failed) {
        result.failed.push({ list: `${list}: ${what}`, error });
      }
      asked.set(key, { at, failed: report.failed.length > 0, wait: report.pollInterval * 1000 });
    } catch (error) {
      result.failed.push({ list, error });
    }
  }

  async function poll(): Promise<PollResult> {
    const result = emptyResult();
    const watched = watchedByConnection(db);
    const versions = new Set(watched.map(({ connection: c }) => `${c.id}:${versionOf(c)}`));
    for (const key of asked.keys()) {
      if (!versions.has(key.slice(0, key.indexOf(" ")))) asked.delete(key);
    }
    for (const key of ciArrived) if (!asked.has(key)) ciArrived.delete(key);
    for (const { connection, repo } of watched) {
      await inTurn(repo, async () => {
        for (const which of ["open", "closed"] as const) {
          await pollDue(connection, repo, which, result);
        }
        // Not only after a poll: links made by hand and webhook deliveries come between them.
        if (asked.get(askedKey(connection, `${repo} open`))?.failed === false) {
          const { written, failed } = await writeBack(repo);
          result.written += written;
          result.failed.push(...failed);
        }
        await pollCiReport(connection, repo, result);
      });
    }
    settleConnections(db, clock(), options.notifier);
    return result;
  }

  async function read(change: GitHubChange): Promise<PollResult> {
    const result = emptyResult();
    // The names come from our own connection, never from the delivery.
    const found = watchedByConnection(db).find(
      (w) => w.repo.toLowerCase() === change.repo.toLowerCase(),
    );
    if (!found) return result;
    const { connection, repo } = found;
    try {
      const only =
        "sha" in change
          ? (pull: LinkedHead) => pull.headSha === change.sha
          : (pull: LinkedHead) => pull.number === change.number;
      if ("number" in change) {
        const path = `/repos/${repo}/pulls/${change.number}`;
        const client = clientFor(connection);
        const { data } = await client.get<GitHubPull>(path);
        client.forget((held) => held === path);
        if (syncOne(repo, data)) result.synced++;
      }
      await pollCi(connection, repo, result, only);
      // CI of no open pull request may be the default branch's or a tag's: the next tick
      // reads them, so the deliveries of one run's many jobs cost one report.
      if ("sha" in change && !openLinkedHeads(db, repo).some(only)) {
        ciArrived.add(askedKey(connection, `${repo} CI`));
      }
      if ("number" in change) await pollReviews(connection, repo, result, only);
    } catch (error) {
      result.failed.push({ list: `${repo}${"sha" in change ? "" : `#${change.number}`}`, error });
    }
    // Not all of it is read: the next tick polls rather than the next reconcile, and notes a broken connection.
    if (result.failed.length > 0) asked.delete(askedKey(connection, `${repo} open`));
    return result;
  }

  function refresh(change: GitHubChange): Promise<PollResult> {
    const what = "sha" in change ? `@${change.sha}` : `#${change.number}`;
    const key = `${change.repo.toLowerCase()}${what}`;
    const joined = waiting.get(key);
    if (joined) return joined;
    const run = inTurn(change.repo, () => {
      waiting.delete(key);
      return read(change);
    });
    waiting.set(key, run);
    return run;
  }

  return { poll, refresh };
}

/**
 * Polls every POLL_TICK_MS inside the server process, one pass at a time, and
 * refreshes what each webhook delivery is about as it arrives. A
 * failed list is reported and polled again when next due. Returns a function
 * that stops the timer, cancels any rate-limit wait and resolves once the pass
 * in flight has ended.
 */
export function startPullRequestPoller(
  db: Database,
  ctx: GitHubConnectionContext,
  {
    everyMs = POLL_TICK_MS,
    clock,
    notifier,
    publicUrl,
    onError = (err: unknown) => console.error("Pull request poll failed:", err),
  }: {
    everyMs?: number;
    clock?: () => Date;
    notifier?: Notifier;
    publicUrl?: string;
    onError?: (err: unknown) => void;
  } = {},
): () => Promise<void> {
  let stopped = false;
  let running: Promise<void> | undefined;
  const waits = new Set<() => void>();
  const halted = () => new Error("The pull request poller stopped.");
  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (stopped) {
        reject(halted());
        return;
      }
      const cancel = () => {
        clearTimeout(timer);
        waits.delete(cancel);
        reject(halted());
      };
      const timer = setTimeout(() => {
        waits.delete(cancel);
        resolve();
      }, ms);
      timer.unref();
      waits.add(cancel);
    });
  const poller = createPullRequestPoller(db, ctx, {
    sleep,
    notifier,
    publicUrl,
    ...(clock ? { clock } : {}),
  });
  const reported = (work: Promise<PollResult>): Promise<void> =>
    work
      .then((result) => {
        if (!stopped) for (const { list, error } of result.failed) onError({ list, error });
      })
      .catch((err) => {
        if (!stopped) onError(err);
      });
  const tick = () => {
    if (stopped || running) return;
    running = reported(poller.poll()).finally(() => {
      running = undefined;
    });
  };
  /** Webhook refreshes still running, so stopping waits for them. */
  const refreshing = new Set<Promise<void>>();
  const unsubscribe = onGitHubChange(db, (change) => {
    const run = reported(poller.refresh(change)).finally(() => refreshing.delete(run));
    refreshing.add(run);
  });
  const timer = setInterval(tick, everyMs);
  timer.unref();
  queueMicrotask(tick);
  return async () => {
    stopped = true;
    clearInterval(timer);
    unsubscribe();
    for (const cancel of [...waits]) cancel();
    await Promise.all([running, ...refreshing]);
  };
}
