// The pull request poller (ADR 0006): ETag polling through each GitHub
// connection of every watched repo it reaches, open pull requests every 60
// seconds and recently closed ones every 5 minutes; one that leaves the open
// list is fetched on its own, so a merge shows within a minute. A longer x-poll-interval
// from GitHub stretches a repo's wait; rate limits make the client wait and
// retry. Each pull request that changed goes to syncPullRequest. With each open
// list the CI rollup and reviews of the open linked pull requests are read. Repos
// with CI reporting on also have their CI read every 5 minutes (ci-failures.ts). It runs in the
// server process beside the sweeps (ADR 0011) and stops cleanly on shutdown.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { createCiReporter, reportsCi } from "./ci-failures.ts";
import { fetchCiRollup, forgetOldCommits, storeCiRollup } from "./ci-rollup.ts";
import type { Database } from "./db/index.ts";
import { githubConnections, pullRequests, watchedRepos } from "./db/schema.ts";
import { createGitHubClient, type GitHubClient, githubApiUrl } from "./github.ts";
import { installationToken } from "./github-apps.ts";
import type { GitHubConnectionContext } from "./github-connections.ts";
import type { Notifier } from "./notifications.ts";
import { openLinkedHeads } from "./pull-request-rows.ts";
import { type GitHubPull, syncPullRequest } from "./pull-requests.ts";
import { fetchChangeRequests, forgetOldReviews, storeChangeRequests } from "./rework.ts";

export const OPEN_POLL_MS = 60_000;
export const CLOSED_POLL_MS = 5 * 60_000;
export const CI_REPORT_POLL_MS = 5 * 60_000;
/** How often the poller looks for a repo that is due. */
export const POLL_TICK_MS = 10_000;
/** Pages of 100 open pull requests read per repo at most. */
const MAX_PAGES = 10;

type ConnectionRow = typeof githubConnections.$inferSelect;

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
  /** Lists that failed, and `<repo>#<number> CI` or `reviews`, with why; the next due time still applies. */
  failed: { list: string; error: unknown }[];
}

export interface PullRequestPollerOptions {
  clock?: () => Date;
  /** How the GitHub client waits out rate limits; defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Told when a CI failure issue opens. */
  notifier?: Notifier;
}

export interface PullRequestPoller {
  /** Polls every list that is due now. */
  poll: () => Promise<PollResult>;
}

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
  /** When each list may be asked for again, by `<repo> open|closed|CI` (lowercase repo). */
  const due = new Map<string, number>();
  const ciReporter = createCiReporter(db, options.notifier);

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
    // A pull request Ashlog holds as open that left the open list was closed or
    // merged: ask for it now rather than wait for the closed list.
    if (which === "open" && changed && seen.size < MAX_PAGES * 100) {
      for (const number of openNumbers(db, repo).filter((n) => !seen.has(n))) {
        sync((await client.get<GitHubPull>(`/repos/${repo}/pulls/${number}`)).data);
      }
    }
    return { synced, pollInterval };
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
    forgetOldCommits(client, repo, [...heads.keys(), ...ciReporter.followed(repo)]);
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

  /** Files a repo's CI failures, when a board has CI reporting on for it and it is due. */
  async function pollCiReport(
    connection: ConnectionRow,
    repo: string,
    result: PollResult,
  ): Promise<void> {
    const list = `${repo} CI`;
    const key = list.toLowerCase();
    const now = clock();
    if (!reportsCi(db, repo) || (due.get(key) ?? 0) > now.getTime()) return;
    due.set(key, now.getTime() + CI_REPORT_POLL_MS);
    result.polled.push(list);
    try {
      const statusesOnly = connection.tokenType === "fine_grained";
      const report = await ciReporter.report(clientFor(connection), repo, statusesOnly, now);
      result.ciReported += report.changed;
      for (const { what, error } of report.failed) {
        result.failed.push({ list: `${list}: ${what}`, error });
      }
      const wait = report.pollInterval * 1000;
      if (wait > CI_REPORT_POLL_MS) due.set(key, now.getTime() + wait);
    } catch (error) {
      result.failed.push({ list, error });
    }
  }

  async function poll(): Promise<PollResult> {
    const result: PollResult = {
      polled: [],
      synced: 0,
      ciChanged: 0,
      reviewsChanged: 0,
      ciReported: 0,
      failed: [],
    };
    for (const { connection, repo } of watchedByConnection(db)) {
      for (const which of ["open", "closed"] as const) {
        const list = `${repo} ${which}`;
        const key = list.toLowerCase();
        const now = clock().getTime();
        if ((due.get(key) ?? 0) > now) continue;
        const every = which === "open" ? OPEN_POLL_MS : CLOSED_POLL_MS;
        due.set(key, now + every);
        result.polled.push(list);
        try {
          const { synced, pollInterval } = await pollList(clientFor(connection), repo, which);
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
      await pollCiReport(connection, repo, result);
    }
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
  const poller = createPullRequestPoller(db, ctx, {
    sleep,
    ...(clock ? { clock } : {}),
    ...(notifier ? { notifier } : {}),
  });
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
