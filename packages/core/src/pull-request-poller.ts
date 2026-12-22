// The pull request poller (ADR 0006): ETag polling through each GitHub
// connection of every watched repo it reaches, open pull requests every 60
// seconds and recently closed ones every 5 minutes; one that leaves the open
// list is fetched on its own, so a merge shows within a minute. A longer x-poll-interval
// from GitHub stretches a repo's wait; rate limits make the client wait and
// retry. Each pull request that changed goes to syncPullRequest. With each open
// list the CI rollup and reviews of the open linked pull requests are read. It runs in the
// server process beside the sweeps (ADR 0011) and stops cleanly on shutdown.
// An App connection whose webhooks arrive is only reconciled every 10 minutes:
// each delivery has the poller read what it is about at once.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { fetchCiRollup, forgetOldCommits, storeCiRollup } from "./ci-rollup.ts";
import type { Database } from "./db/index.ts";
import { githubConnections, pullRequests, watchedRepos } from "./db/schema.ts";
import { createGitHubClient, type GitHubClient, githubApiUrl } from "./github.ts";
import { installationToken } from "./github-apps.ts";
import type { GitHubConnectionContext } from "./github-connections.ts";
import { type GitHubChange, onGitHubChange, webhooksArrive } from "./github-webhooks.ts";
import { openLinkedHeads } from "./pull-request-rows.ts";
import { type GitHubPull, syncPullRequest } from "./pull-requests.ts";
import { fetchChangeRequests, forgetOldReviews, storeChangeRequests } from "./rework.ts";

export const OPEN_POLL_MS = 60_000;
export const CLOSED_POLL_MS = 5 * 60_000;
/** Both lists, through a connection whose webhooks arrive: GitHub never redelivers a failure. */
export const RECONCILE_POLL_MS = 10 * 60_000;
/** How often the poller looks for a repo that is due. */
export const POLL_TICK_MS = 10_000;
/** Pages of 100 open pull requests read per repo at most. */
const MAX_PAGES = 10;

type ConnectionRow = typeof githubConnections.$inferSelect;
type LinkedHead = ReturnType<typeof openLinkedHeads>[number];
const all = () => true;

export interface PollResult {
  /** owner/name of the lists that were asked for, `<repo> open` or `<repo> closed`. */
  polled: string[];
  /** Pull requests stored, created or changed. */
  synced: number;
  /** CI rollups that changed. */
  ciChanged: number;
  /** Pull requests whose change requests changed. */
  reviewsChanged: number;
  /** Lists that failed, and `<repo>#<number> CI` or `reviews`, with why; the next due time still applies. */
  failed: { list: string; error: unknown }[];
}

export interface PullRequestPollerOptions {
  clock?: () => Date;
  /** How the GitHub client waits out rate limits; defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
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
  failed: [],
});

/** Each watched repo, once, with the oldest connection that reaches it. */
function watchedByConnection(db: Database): { connection: ConnectionRow; repo: string }[] {
  const watched = new Set(
    db
      .selectDistinct({ repo: sql<string>`lower(${watchedRepos.repo})` })
      .from(watchedRepos)
      .all()
      .map((r) => r.repo),
  );
  const seen = new Set<string>();
  const out: { connection: ConnectionRow; repo: string }[] = [];
  for (const connection of db
    .select()
    .from(githubConnections)
    .orderBy(asc(githubConnections.id))
    .all()) {
    if (connection.kind === "app" && connection.installationId === null) continue;
    for (const repo of JSON.parse(connection.repos) as string[]) {
      const lower = repo.toLowerCase();
      if (!watched.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      out.push({ connection, repo });
    }
  }
  return out;
}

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
  /** When each list was last asked for, whether that failed and the wait GitHub set, by `<repo> open|closed` (lowercase repo). */
  const asked = new Map<string, { at: number; failed: boolean; wait: number }>();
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
      if (row.kind === "app") return installationToken(db, ctx, row.id, clock());
      if (row.tokenEnv) return env[row.tokenEnv]?.trim() ?? "";
      return row.tokenBox ? ctx.box.open(row.tokenBox) : "";
    };
  }

  function clientFor(row: ConnectionRow): GitHubClient {
    const version = `${row.updatedAt}:${row.installationId}`;
    const held = clients.get(row.id);
    if (held?.version === version) return held.client;
    const client = createGitHubClient({
      credential: credential(row),
      baseUrl: ctx.apiUrl ?? githubApiUrl(env),
      now: () => clock().getTime(),
      ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
    clients.set(row.id, { version, client });
    return client;
  }

  /** Stores a pull request; true when that created, changed or linked it. */
  function syncOne(repo: string, pull: GitHubPull): boolean {
    const result = syncPullRequest(db, repo, pull, clock());
    return result.created || result.changed.length > 0 || result.linked.length > 0;
  }

  async function pollList(
    client: GitHubClient,
    repo: string,
    which: "open" | "closed",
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
    // A pull request Ashlog holds as open that left the open list was closed or
    // merged: ask for it now rather than wait for the closed list.
    if (which === "open" && changed && seen.size < MAX_PAGES * 100) {
      for (const number of openNumbers(db, repo).filter((n) => !seen.has(n))) {
        sync((await client.get<GitHubPull>(`/repos/${repo}/pulls/${number}`)).data);
      }
    }
    return { synced, pollInterval };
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
    if (!only) forgetOldCommits(client, repo, [...heads.keys()]);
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
        const { changeRequests, pollInterval } = await fetchChangeRequests(client, repo, number);
        longest = Math.max(longest, pollInterval);
        if (storeChangeRequests(db, id, changeRequests)) result.reviewsChanged++;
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
    const key = list.toLowerCase();
    const now = clock().getTime();
    const last = asked.get(key);
    const usual = which === "open" ? OPEN_POLL_MS : CLOSED_POLL_MS;
    // A reconcile that failed is tried again at the usual pace.
    const every = webhooksArrive(connection) && !last?.failed ? RECONCILE_POLL_MS : usual;
    if (last && now < last.at + Math.max(every, last.wait)) return;
    asked.set(key, { at: now, failed: true, wait: 0 });
    result.polled.push(list);
    try {
      const { synced, pollInterval } = await pollList(clientFor(connection), repo, which);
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

  async function poll(): Promise<PollResult> {
    const result = emptyResult();
    for (const { connection, repo } of watchedByConnection(db)) {
      await inTurn(repo, async () => {
        for (const which of ["open", "closed"] as const) {
          await pollDue(connection, repo, which, result);
        }
      });
    }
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
    if ("sha" in change) {
      await pollCi(connection, repo, result, (pull) => pull.headSha === change.sha);
      return result;
    }
    const path = `/repos/${repo}/pulls/${change.number}`;
    try {
      const client = clientFor(connection);
      const { data } = await client.get<GitHubPull>(path);
      client.forget((held) => held === path);
      if (syncOne(repo, data)) result.synced++;
      const only = (pull: LinkedHead) => pull.number === change.number;
      await pollCi(connection, repo, result, only);
      await pollReviews(connection, repo, result, only);
    } catch (error) {
      result.failed.push({ list: `${repo}#${change.number}`, error });
    }
    return result;
  }

  async function readOrPollSoon(change: GitHubChange): Promise<PollResult> {
    const result = await read(change);
    // What the delivery was about is not read yet: the next tick polls rather than the next reconcile.
    if (result.failed.length > 0) asked.delete(`${change.repo.toLowerCase()} open`);
    return result;
  }

  function refresh(change: GitHubChange): Promise<PollResult> {
    const what = "sha" in change ? `@${change.sha}` : `#${change.number}`;
    const key = `${change.repo.toLowerCase()}${what}`;
    const joined = waiting.get(key);
    if (joined) return joined;
    const run = inTurn(change.repo, () => {
      waiting.delete(key);
      return readOrPollSoon(change);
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
    onError = (err: unknown) => console.error("Pull request poll failed:", err),
  }: {
    everyMs?: number;
    clock?: () => Date;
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
  const poller = createPullRequestPoller(db, ctx, { sleep, ...(clock ? { clock } : {}) });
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
