// The pull request poller (ADR 0006): ETag polling through each GitHub
// connection of every watched repo it reaches, open pull requests every 60
// seconds and recently closed ones every 5 minutes; one that leaves the open
// list is fetched on its own, so a merge shows within a minute. A longer x-poll-interval
// from GitHub stretches a repo's wait; rate limits make the client wait and
// retry. Each pull request that changed goes to syncPullRequest. With each open
// list the CI rollup and reviews of the open linked pull requests are read, and the
// list itself tells whether the connection works (github-health.ts). It runs in the
// server process beside the sweeps (ADR 0011) and stops cleanly on shutdown.
import { and, eq, inArray, sql } from "drizzle-orm";
import { fetchCiRollup, forgetOldCommits, storeCiRollup } from "./ci-rollup.ts";
import type { Database } from "./db/index.ts";
import { pullRequests } from "./db/schema.ts";
import { createGitHubClient, type GitHubClient, GitHubError, githubApiUrl } from "./github.ts";
import { forgetInstallationToken, installationToken } from "./github-apps.ts";
import type { GitHubConnectionContext } from "./github-connections.ts";
import {
  BrokenCredential,
  type ConnectionRow,
  recordRepoFailed,
  recordRepoSynced,
  settleConnections,
  watchedByConnection,
} from "./github-health.ts";
import type { Notifier } from "./notifications.ts";
import { openLinkedHeads } from "./pull-request-rows.ts";
import { type GitHubPull, syncPullRequest } from "./pull-requests.ts";
import { fetchChangeRequests, forgetOldReviews, storeChangeRequests } from "./rework.ts";

export const OPEN_POLL_MS = 60_000;
export const CLOSED_POLL_MS = 5 * 60_000;
/** How often the poller looks for a repo that is due. */
export const POLL_TICK_MS = 10_000;
/** Pages of 100 open pull requests read per repo at most. */
const MAX_PAGES = 10;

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
  /** Told once when a connection starts failing. */
  notifier?: Notifier | undefined;
}

export interface PullRequestPoller {
  /** Polls every list that is due now. */
  poll: () => Promise<PollResult>;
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
  /**
   * When each list may be asked for again, by connection, its version and
   * `<repo> open|closed`: a replaced token or new install is tried at once.
   */
  const due = new Map<string, number>();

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
      ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
    clients.set(row.id, { version, client });
    return client;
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
      const result = syncPullRequest(db, repo, pull, clock());
      if (result.created || result.changed.length > 0 || result.linked.length > 0) synced++;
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

  /** Reads the CI of a repo's open linked pull requests; one that fails does not stop the rest. */
  async function pollCi(
    connection: ConnectionRow,
    repo: string,
    result: PollResult,
  ): Promise<number> {
    const client = clientFor(connection);
    const statusesOnly = connection.tokenType === "fine_grained";
    /** The pull requests at each head commit; two may share one, and it is read once. */
    const heads = new Map<string, { id: number; number: number }[]>();
    for (const { headSha, ...pull } of openLinkedHeads(db, repo)) {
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
    forgetOldCommits(client, repo, [...heads.keys()]);
    return longest;
  }

  /** Reads the reviews of a repo's open linked pull requests; one that fails does not stop the rest. */
  async function pollReviews(
    connection: ConnectionRow,
    repo: string,
    result: PollResult,
  ): Promise<number> {
    const client = clientFor(connection);
    const pulls = openLinkedHeads(db, repo);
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
    forgetOldReviews(
      client,
      repo,
      pulls.map((p) => p.number),
    );
    return longest;
  }

  async function poll(): Promise<PollResult> {
    const result: PollResult = {
      polled: [],
      synced: 0,
      ciChanged: 0,
      reviewsChanged: 0,
      failed: [],
    };
    const watched = watchedByConnection(db);
    const versions = new Set(watched.map(({ connection: c }) => `${c.id}:${versionOf(c)}`));
    for (const key of due.keys()) {
      if (!versions.has(key.slice(0, key.indexOf(" ")))) due.delete(key);
    }
    for (const { connection, repo } of watched) {
      for (const which of ["open", "closed"] as const) {
        const list = `${repo} ${which}`;
        const key = `${connection.id}:${versionOf(connection)} ${list.toLowerCase()}`;
        const now = clock().getTime();
        if ((due.get(key) ?? 0) > now) continue;
        const every = which === "open" ? OPEN_POLL_MS : CLOSED_POLL_MS;
        due.set(key, now + every);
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
          const wait = Math.max(...intervals) * 1000;
          if (wait > every) due.set(key, now + wait);
        } catch (error) {
          result.failed.push({ list, error });
        }
      }
    }
    settleConnections(db, clock(), options.notifier);
    return result;
  }

  return { poll };
}

/**
 * Polls every POLL_TICK_MS inside the server process, one pass at a time. A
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
    onError = (err: unknown) => console.error("Pull request poll failed:", err),
  }: {
    everyMs?: number;
    clock?: () => Date;
    notifier?: Notifier;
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
  const poller = createPullRequestPoller(db, ctx, { sleep, notifier, ...(clock ? { clock } : {}) });
  const tick = () => {
    if (stopped || running) return;
    running = poller
      .poll()
      .then((result) => {
        if (!stopped) for (const { list, error } of result.failed) onError({ list, error });
      })
      .catch((err) => {
        if (!stopped) onError(err);
      })
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  queueMicrotask(tick);
  return async () => {
    stopped = true;
    clearInterval(timer);
    for (const cancel of [...waits]) cancel();
    await running;
  };
}
