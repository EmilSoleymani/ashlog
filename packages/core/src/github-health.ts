// Whether each GitHub connection works (ADR 0006 consequences). The poller
// reports how reading each watched repo went; a connection fails while any repo
// it serves does. Only answers that need a person count: a refused credential, an
// App that is gone, a repo out of reach. Network errors, GitHub outages and rate
// limits pass on their own, so they change nothing but how old the last sync is.
// Links and last-known pull request state are never touched here.
import { asc, eq, sql } from "drizzle-orm";
import { type Database, transact } from "./db/index.ts";
import {
  type GITHUB_FAILURES,
  githubConnections,
  githubRepoSyncs,
  type pullRequests,
  watchedRepos,
} from "./db/schema.ts";
import { GitHubError } from "./github.ts";
import { type Change, publishChange } from "./live.ts";
import type { Notifier } from "./notifications.ts";

export type GitHubFailure = (typeof GITHUB_FAILURES)[number];
export type ConnectionRow = typeof githubConnections.$inferSelect;

/** Thrown in place of a request when the connection has no credential to send. */
export class BrokenCredential extends Error {
  readonly failure: GitHubFailure;

  constructor(failure: "app_uninstalled" | "credential_unavailable") {
    super(`The GitHub connection's credential does not work (${failure}).`);
    this.name = "BrokenCredential";
    this.failure = failure;
  }
}

/** Each watched repo, once, with the oldest connection that reaches it. */
export function watchedByConnection(db: Database): { connection: ConnectionRow; repo: string }[] {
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

/** The failure an error means, or undefined for one that passes on its own. */
function failureOf(
  connection: ConnectionRow,
  error: unknown,
  now: Date,
): GitHubFailure | undefined {
  if (error instanceof BrokenCredential) return error.failure;
  if (!(error instanceof GitHubError) || error.rateLimited) return undefined;
  if (error.githubStatus === 401) {
    if (connection.kind === "app") return "app_uninstalled";
    const expired = connection.expiresAt !== null && Date.parse(connection.expiresAt) <= +now;
    return expired ? "token_expired" : "token_refused";
  }
  return error.githubStatus === 403 || error.githubStatus === 404 ? "repo_unreachable" : undefined;
}

/** Pull requests on any board may have become, or stopped being, not synced. */
const SYNC_CHANGED: Change = { event: "board.changed", boardId: null };

const failureOn = (db: Database, repo: string): GitHubFailure | null =>
  db
    .select({ failure: githubRepoSyncs.failure })
    .from(githubRepoSyncs)
    .where(eq(githubRepoSyncs.repo, repo.toLowerCase()))
    .get()?.failure ?? null;

/** Notes that a repo was read through a connection. */
export function recordRepoSynced(
  db: Database,
  connection: ConnectionRow,
  repo: string,
  now: Date,
): void {
  const at = now.toISOString();
  const set = { connectionId: connection.id, syncedAt: at, failure: null };
  transact(db, () => {
    if (failureOn(db, repo) !== null || connection.lastSyncedAt === null) {
      publishChange(db, SYNC_CHANGED);
    }
    db.insert(githubRepoSyncs)
      .values({ repo: repo.toLowerCase(), ...set })
      .onConflictDoUpdate({ target: githubRepoSyncs.repo, set })
      .run();
    db.update(githubConnections)
      .set({ lastSyncedAt: at })
      .where(eq(githubConnections.id, connection.id))
      .run();
  });
}

/** Notes that a repo could not be read, when the reason needs a person. */
export function recordRepoFailed(
  db: Database,
  connection: ConnectionRow,
  repo: string,
  error: unknown,
  now: Date,
): void {
  const failure = failureOf(connection, error, now);
  if (!failure) return;
  if (failureOn(db, repo) === null) publishChange(db, SYNC_CHANGED);
  const set = { connectionId: connection.id, failure };
  db.insert(githubRepoSyncs)
    .values({ repo: repo.toLowerCase(), ...set })
    .onConflictDoUpdate({ target: githubRepoSyncs.repo, set })
    .run();
}

function messageOf(connection: ConnectionRow, failure: GitHubFailure, repos: string[]): string {
  switch (failure) {
    case "token_expired":
      return "The token has expired. Replace it to sync again.";
    case "token_refused":
      return "GitHub refused the token: it was revoked or deleted. Replace it to sync again.";
    case "app_uninstalled":
      return "The App is no longer installed, or it was suspended. Install it on GitHub again, then check the install.";
    case "credential_unavailable":
      return connection.tokenEnv
        ? `The variable ${connection.tokenEnv} is not set on the server. Set it and restart Ashlog.`
        : "Ashlog can't open the saved secret, because its secret key changed. Restore the key, or set the connection up again.";
    case "repo_unreachable":
      return `GitHub no longer lets this connection read ${repos.join(", ")}. Give it access again, or stop watching ${repos.length === 1 ? "the repo" : "those repos"}.`;
  }
}

/**
 * Brings every connection's health in line with its repos after a poll. One that
 * starts failing is announced once; it is announced again only after every repo
 * it serves was read again and one then failed anew. An App known to be
 * uninstalled serves no repo, so it keeps its failure until it is installed.
 */
export function settleConnections(db: Database, now: Date, notifier?: Notifier): void {
  const started: number[] = [];
  const changed = transact(db, () => {
    let any = false;
    const served = watchedByConnection(db);
    const names = new Set(served.map((s) => s.repo.toLowerCase()));
    const failing = new Map<string, typeof githubRepoSyncs.$inferSelect>();
    for (const row of db.select().from(githubRepoSyncs).all()) {
      if (row.failure === null) continue;
      if (names.has(row.repo)) {
        failing.set(row.repo, row);
        continue;
      }
      // Nothing reads it now, so it has no failure of its own; see notSyncedSince.
      db.update(githubRepoSyncs)
        .set({ failure: null })
        .where(eq(githubRepoSyncs.repo, row.repo))
        .run();
    }
    for (const connection of db.select().from(githubConnections).all()) {
      if (connection.kind === "app" && connection.installationId === null) continue;
      const broken = served.flatMap(({ connection: c, repo }) => {
        const row = failing.get(repo.toLowerCase());
        return c.id === connection.id && row?.connectionId === c.id && row.failure
          ? [{ repo, failure: row.failure }]
          : [];
      });
      // A credential that fails says more than a repo it can't reach.
      const failure = (broken.find((b) => b.failure !== "repo_unreachable") ?? broken[0])?.failure;
      const message = failure
        ? messageOf(
            connection,
            failure,
            broken.map((b) => b.repo),
          )
        : null;
      if (connection.failure === (failure ?? null) && connection.failureMessage === message) {
        continue;
      }
      any = true;
      if (failure && connection.failingSince === null) started.push(connection.id);
      db.update(githubConnections)
        .set({
          failure: failure ?? null,
          failureMessage: message,
          failingSince: failure ? (connection.failingSince ?? now.toISOString()) : null,
        })
        .where(eq(githubConnections.id, connection.id))
        .run();
    }
    return any;
  });
  if (changed) publishChange(db, SYNC_CHANGED);
  for (const connectionId of started) {
    notifier?.notify({ event: "github_connection_failing", connectionId });
  }
}

/**
 * Tells since when a pull request is not synced: null while a connection reads
 * its repo, and for one GitHub never told Ashlog about. Read once per list.
 */
export function notSyncedSince(
  db: Database,
): (row: typeof pullRequests.$inferSelect) => string | null {
  const reached = new Set(watchedByConnection(db).map((w) => w.repo.toLowerCase()));
  const syncs = new Map(
    db
      .select()
      .from(githubRepoSyncs)
      .all()
      .map((r) => [r.repo, r]),
  );
  return (row) => {
    const repo = row.repo.toLowerCase();
    const sync = syncs.get(repo);
    if (row.state === null || (reached.has(repo) && !sync?.failure)) return null;
    const times = [sync?.syncedAt, row.syncedAt].filter((t) => typeof t === "string");
    return times.sort().at(-1) ?? null;
  };
}
