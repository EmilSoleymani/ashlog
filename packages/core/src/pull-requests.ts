// Ashlog's record of GitHub pull requests and their links to issues
// (CONTEXT.md: Linked pull request; ADR 0007). The poller hands every pull
// request it sees to syncPullRequest, which stores its state, links it to the
// issues whose keys it names (only keys of boards that watch its repo) and to
// the run its `Ashlog-Run` trailer names, and records what changed on each
// linked issue with the actor GitHub. A done hand-back links by URL instead.
import { and, eq, sql } from "drizzle-orm";
import { type Changes, recordActivity } from "./activity.ts";
import { GITHUB_ACTOR } from "./actors.ts";
import type { Database } from "./db/index.ts";
import {
  boards,
  type PULL_REQUEST_LINK_SOURCES,
  type PULL_REQUEST_STATES,
  pullRequestLinks,
  pullRequests,
  runs,
  watchedRepos,
} from "./db/schema.ts";
import { moveDoneOnMerge } from "./done-on-merge.ts";
import { getIssue } from "./issues.ts";

export type PullRequestState = (typeof PULL_REQUEST_STATES)[number];
type LinkSource = (typeof PULL_REQUEST_LINK_SOURCES)[number];
type Row = typeof pullRequests.$inferSelect;

/** A pull request as GitHub's pull request list returns it (the fields Ashlog reads). */
export interface GitHubPull {
  number: number;
  html_url?: string;
  state: "open" | "closed";
  draft?: boolean;
  title: string;
  body?: string | null;
  head: { ref: string; sha: string };
  user?: { login: string } | null;
  created_at?: string;
  updated_at?: string;
  closed_at?: string | null;
  merged_at?: string | null;
}

/** An issue key named in text: uppercase, whole word, such as ASH-42. */
const KEY_IN_TEXT = /(?<![A-Za-z0-9_])([A-Z][A-Z0-9]{1,9})-([1-9][0-9]*)(?![A-Za-z0-9_])/g;

/** The `Ashlog-Run: <run_id>` trailer, on a line of its own. */
const RUN_TRAILER = /^[ \t]*Ashlog-Run:[ \t]*([1-9][0-9]*)[ \t]*$/im;

/** The issue keys a pull request's branch name, title and body name, in order, once each. */
export function issueKeysIn(...texts: (string | null | undefined)[]): string[] {
  const keys = new Set<string>();
  for (const text of texts) {
    for (const match of (text ?? "").matchAll(KEY_IN_TEXT)) keys.add(`${match[1]}-${match[2]}`);
  }
  return [...keys];
}

/** The run id an `Ashlog-Run` trailer names, if any. */
export function runIdInTrailer(body: string | null | undefined): number | undefined {
  const match = RUN_TRAILER.exec(body ?? "");
  return match ? Number(match[1]) : undefined;
}

/** What Ashlog calls a pull request's state: merged and draft told apart. */
export function pullRequestState(pull: GitHubPull): PullRequestState {
  if (pull.merged_at) return "merged";
  if (pull.state === "closed") return "closed";
  return pull.draft ? "draft" : "open";
}

const findRow = (db: Database, repo: string, number: number): Row | undefined =>
  db
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(sql`lower(${pullRequests.repo})`, repo.toLowerCase()),
        eq(pullRequests.number, number),
      ),
    )
    .get();

/** owner/name and number of a https://github.com/<owner>/<repo>/pull/<n> URL. */
function parseUrl(url: string): { repo: string; number: number } {
  const [owner, name, , number] = new URL(url).pathname.split("/").filter(Boolean);
  return { repo: `${owner}/${name}`, number: Number(number) };
}

/** The record of the pull request at a URL, made (not yet synced) when Ashlog has none. */
export function ensurePullRequest(db: Database, url: string, at: string): number {
  const { repo, number } = parseUrl(url);
  const found = findRow(db, repo, number);
  if (found) return found.id;
  return db.insert(pullRequests).values({ repo, number, url, createdAt: at }).returning().get().id;
}

/** Links a pull request to an issue; false when they were already linked. */
export function linkPullRequest(
  db: Database,
  link: { issueId: number; pullRequestId: number; source: LinkSource; runId?: number | null },
  at: string,
): boolean {
  const inserted = db
    .insert(pullRequestLinks)
    .values({ ...link, runId: link.runId ?? null, createdAt: at })
    .onConflictDoNothing()
    .returning()
    .all();
  return inserted.length > 0;
}

/** The ids of the issues the keys name, keeping only keys of boards that watch the repo. */
function issuesByKey(db: Database, repo: string, keys: string[]): number[] {
  if (keys.length === 0) return [];
  const watching = new Set(
    db
      .select({ key: boards.key })
      .from(watchedRepos)
      .innerJoin(boards, eq(boards.id, watchedRepos.boardId))
      .where(eq(sql`lower(${watchedRepos.repo})`, repo.toLowerCase()))
      .all()
      .map((b) => b.key),
  );
  const ids = new Set<number>();
  for (const key of keys) {
    if (!watching.has(key.slice(0, key.lastIndexOf("-")))) continue;
    try {
      ids.add(getIssue(db, key).id);
    } catch {
      // A key of a watching board that names no issue links nothing.
    }
  }
  return [...ids];
}

/** The fields whose changes show in activity. */
const SHOWN = ["state", "title", "branch", "headSha"] as const;

export interface SyncedPullRequest {
  pullRequestId: number;
  /** Ashlog had no record of it before. */
  created: boolean;
  /** The shown fields that changed. */
  changed: string[];
  /** Issues it was linked to by key this time. */
  linked: number[];
}

/**
 * Stores what GitHub says about one pull request on a repo, links it by key and
 * trailer, and records the change on each issue it is linked to, as GitHub. A
 * new state or link may then move the issue to Done (done on merge).
 */
export function syncPullRequest(
  db: Database,
  repo: string,
  pull: GitHubPull,
  now = new Date(),
): SyncedPullRequest {
  const at = now.toISOString();
  return db.transaction((): SyncedPullRequest => {
    const before = findRow(db, repo, pull.number);
    const trailerRun = runIdInTrailer(pull.body);
    const runId =
      trailerRun !== undefined &&
      db.select({ id: runs.id }).from(runs).where(eq(runs.id, trailerRun)).get()
        ? trailerRun
        : (before?.runId ?? null);
    const fields = {
      state: pullRequestState(pull),
      title: pull.title,
      branch: pull.head.ref,
      headSha: pull.head.sha,
      author: pull.user?.login ?? null,
      runId,
      openedAt: pull.created_at ?? null,
      closedAt: pull.closed_at ?? null,
      mergedAt: pull.merged_at ?? null,
      githubUpdatedAt: pull.updated_at ?? null,
      syncedAt: at,
    };
    const row = before
      ? (db
          .update(pullRequests)
          .set(fields)
          .where(eq(pullRequests.id, before.id))
          .returning()
          .get() as Row)
      : db
          .insert(pullRequests)
          .values({
            repo,
            number: pull.number,
            url: pull.html_url ?? `https://github.com/${repo}/pull/${pull.number}`,
            ...fields,
            createdAt: at,
          })
          .returning()
          .get();
    const changes: Changes = {};
    for (const field of SHOWN) {
      const from = before?.[field] ?? null;
      if (from !== row[field]) changes[field] = { from, to: row[field] };
    }
    const keys = issueKeysIn(pull.head.ref, pull.title, pull.body);
    const linked = issuesByKey(db, repo, keys).filter((issueId) =>
      linkPullRequest(db, { issueId, pullRequestId: row.id, source: "key" }, at),
    );
    const links = db
      .select({ issueId: pullRequestLinks.issueId })
      .from(pullRequestLinks)
      .where(eq(pullRequestLinks.pullRequestId, row.id))
      .all();
    for (const { issueId } of links) {
      const issue = getIssue(db, issueId);
      const boardId = db
        .select({ id: boards.id })
        .from(boards)
        .where(eq(boards.key, issue.boardKey))
        .get()?.id as number;
      const isNew = linked.includes(issueId);
      if (!isNew && Object.keys(changes).length === 0) continue;
      const merged = changes.state?.to === "merged";
      recordActivity(db, GITHUB_ACTOR, {
        boardId,
        issueId,
        pullRequestId: row.id,
        action: isNew
          ? "pull_request.linked"
          : merged
            ? "pull_request.merged"
            : "pull_request.updated",
        changes: isNew
          ? { pullRequest: { from: null, to: row.url }, state: { from: null, to: row.state } }
          : changes,
        at,
      });
      if (isNew || changes.state) moveDoneOnMerge(db, issueId, at, row.id);
    }
    return { pullRequestId: row.id, created: !before, changed: Object.keys(changes), linked };
  });
}
