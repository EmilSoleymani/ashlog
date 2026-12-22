// Ashlog's record of GitHub pull requests and their links to issues
// (CONTEXT.md: Linked pull request; ADR 0007). The poller hands every pull
// request it sees to syncPullRequest, which stores its state, links it to the
// issues whose keys it names (only keys of boards that watch its repo) and to
// the run its `Ashlog-Run` trailer names, and records what changed on each
// linked issue with the actor GitHub. A done hand-back links by URL instead, and
// people and agents link and unlink by hand. An unlinked row stays with its
// removedAt, so nothing automatic links it again; only linking by hand does.
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { type Changes, recordActivity } from "./activity.ts";
import { type Actor, checkActor, GITHUB_ACTOR } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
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
import { AshlogError, notFound, validationFailed } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { getIssue, type Issue, parse } from "./issues.ts";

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

/** A GitHub pull request URL: https://github.com/<owner>/<repo>/pull/<number>. */
export const PULL_REQUEST_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]{0,9}$/;

export const PullRequestUrlSchema = z
  .string()
  .trim()
  .regex(PULL_REQUEST_URL, "must be a GitHub pull request URL");

export const LinkPullRequestSchema = z.object({
  /** The pull request's URL, on a repo the issue's board watches. */
  url: PullRequestUrlSchema,
});
export type LinkPullRequestInput = z.input<typeof LinkPullRequestSchema>;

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

/** Links a pull request to an issue; false when they already were, or the link was removed. */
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
      .where(and(eq(pullRequestLinks.pullRequestId, row.id), isNull(pullRequestLinks.removedAt)))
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

/** The board's watched repos, lowercase. */
function watchedNames(db: Database, boardKey: string): Set<string> {
  return new Set(
    db
      .select({ repo: watchedRepos.repo })
      .from(watchedRepos)
      .where(eq(watchedRepos.boardId, getBoardRow(db, boardKey).id))
      .all()
      .map((r) => r.repo.toLowerCase()),
  );
}

/** Refuses a pull request on a repo the board does not watch: Ashlog could never follow it. */
function checkWatched(watched: Set<string>, boardKey: string, url: string): void {
  const { repo } = parseUrl(url);
  if (watched.has(repo.toLowerCase())) return;
  throw new AshlogError(
    "repo_not_watched",
    `Board ${boardKey} does not watch ${repo}, so ${url} cannot be linked to its issues.`,
    `Use pull requests on the board's watched repos (GET /boards/${boardKey}/repos), or ask a person to watch ${repo} in board settings.`,
  );
}

const linkOf = (issueId: number, pullRequestId: number) =>
  and(eq(pullRequestLinks.issueId, issueId), eq(pullRequestLinks.pullRequestId, pullRequestId));

function recordHandLink(
  db: Database,
  actor: Actor,
  issue: Issue,
  pullRequest: { id: number; url: string },
  linked: boolean,
  at: string,
) {
  const { id, url } = pullRequest;
  recordActivity(db, actor, {
    boardId: getBoardRow(db, issue.boardKey).id,
    issueId: issue.id,
    pullRequestId: id,
    action: linked ? "pull_request.linked" : "pull_request.unlinked",
    changes: { pullRequest: linked ? { from: null, to: url } : { from: url, to: null } },
    at,
  });
}

/**
 * Links a pull request to an issue by hand. It brings back a link that was
 * removed; one that is there already changes nothing.
 */
export function addPullRequestLink(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: LinkPullRequestInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const { url } = parse(
    LinkPullRequestSchema,
    input,
    "Send { url }, like https://github.com/owner/repo/pull/12.",
  );
  const at = now.toISOString();
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    checkWrite(db, actor, { kind: "issue", issue });
    checkWatched(watchedNames(db, issue.boardKey), issue.boardKey, url);
    const pullRequestId = ensurePullRequest(db, url, at);
    const runId = actor.kind === "agent" ? (actor.runId ?? null) : null;
    const revived = db
      .update(pullRequestLinks)
      .set({ source: "hand", createdAt: at, removedAt: null, ...(runId ? { runId } : {}) })
      .where(and(linkOf(issue.id, pullRequestId), isNotNull(pullRequestLinks.removedAt)))
      .returning()
      .all();
    if (
      revived.length > 0 ||
      linkPullRequest(db, { issueId: issue.id, pullRequestId, source: "hand", runId }, at)
    ) {
      recordHandLink(db, actor, issue, { id: pullRequestId, url }, true, at);
      moveDoneOnMerge(db, issue.id, at, pullRequestId);
    }
    return getIssue(db, issue.id);
  });
}

/** Removes a pull request's link to an issue, however it was made. Nothing automatic links it again. */
export function removePullRequestLink(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: LinkPullRequestInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const { url } = parse(
    LinkPullRequestSchema,
    input,
    "Name the pull request by its URL, like https://github.com/owner/repo/pull/12.",
  );
  const at = now.toISOString();
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    checkWrite(db, actor, { kind: "issue", issue });
    const { repo, number } = parseUrl(url);
    const row = findRow(db, repo, number);
    const removed = row
      ? db
          .update(pullRequestLinks)
          .set({ removedAt: at })
          .where(and(linkOf(issue.id, row.id), isNull(pullRequestLinks.removedAt)))
          .returning()
          .all()
      : [];
    if (!row || removed.length === 0) {
      throw notFound(
        `${issue.key} is not linked to ${url}.`,
        `See its pull requests with GET /issues/${issue.key}.`,
      );
    }
    recordHandLink(db, actor, issue, row, false, at);
    // It may have been the last one still open.
    moveDoneOnMerge(db, issue.id, at, row.id);
    return getIssue(db, issue.id);
  });
}

/** The pull requests whose trailer names the run, opened during its claim and on no issue yet. */
function trailerPullRequests(db: Database, runId: number, since: string): Row[] {
  return db
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.runId, runId),
        ne(pullRequests.state, "closed"),
        // A run may hold several issues in turn, so an earlier issue's pull requests stay out.
        // GitHub's times have no milliseconds, so both sides compare in whole seconds.
        sql`unixepoch(coalesce(${pullRequests.openedAt}, ${pullRequests.createdAt})) >= unixepoch(${since})`,
        sql`not exists (select 1 from pull_request_links l
          where l.pull_request_id = ${pullRequests.id} and l.removed_at is null)`,
      ),
    )
    .all();
}

export interface HandedBackPullRequests {
  /** Listed pull requests that stay unlinked, because their link was removed. */
  removed: string[];
  /** The issue's watched repos that none of its pull requests is on. */
  missingRepos: string[];
}

/**
 * Links what a done hand-back brings (ADR 0007), inside the caller's
 * transaction: the pull requests it lists and those the run's trailer names,
 * beside the ones already linked. Refuses a listed one on a repo the board does
 * not watch, and a hand-back that leaves the issue without any.
 */
export function linkHandedBack(
  db: Database,
  issue: Issue,
  runId: number,
  urls: string[],
  at: string,
): HandedBackPullRequests {
  const watched = watchedNames(db, issue.boardKey);
  for (const url of urls) checkWatched(watched, issue.boardKey, url);
  const listed = new Map(urls.map((url) => [ensurePullRequest(db, url, at), url]));
  const byTrailer = trailerPullRequests(db, runId, issue.claim?.since ?? at)
    .filter((p) => watched.has(p.repo.toLowerCase()))
    .map((p) => p.id);
  for (const pullRequestId of new Set([...listed.keys(), ...byTrailer])) {
    const link = { issueId: issue.id, pullRequestId, source: "hand_back", runId } as const;
    if (!linkPullRequest(db, link, at)) {
      // Linked by key before: keep that, and note the run that handed it back.
      db.update(pullRequestLinks)
        .set({ runId })
        .where(and(linkOf(issue.id, pullRequestId), isNull(pullRequestLinks.runId)))
        .run();
    }
  }
  const live = db
    .select({ id: pullRequests.id, repo: pullRequests.repo, state: pullRequests.state })
    .from(pullRequestLinks)
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestLinks.pullRequestId))
    .where(and(eq(pullRequestLinks.issueId, issue.id), isNull(pullRequestLinks.removedAt)))
    .all();
  const removed = [...listed].filter(([id]) => !live.some((p) => p.id === id)).map(([, u]) => u);
  // One from earlier work that is merged or closed does not stand in for this hand-back's own.
  const brought = live.some(
    (p) =>
      listed.has(p.id) ||
      byTrailer.includes(p.id) ||
      (p.state !== "merged" && p.state !== "closed" && watched.has(p.repo.toLowerCase())),
  );
  if (!brought) {
    throw validationFailed(
      removed.length > 0
        ? `A done hand-back needs a pull request, and ${removed.join(", ")} was unlinked from ${issue.key}.`
        : "A done hand-back must list the pull requests the run opened.",
      removed.length > 0
        ? "Link it again by hand (link_pull_request) if it belongs to the issue, or list the right ones."
        : "Send pullRequests: every pull request for the issue, once all are open, like https://github.com/owner/repo/pull/12.",
    );
  }
  const covered = new Set(
    live.filter((p) => p.state !== "closed").map((p) => p.repo.toLowerCase()),
  );
  return {
    removed,
    missingRepos: issue.repos
      .filter((r) => r.watched && !covered.has(r.repo.toLowerCase()))
      .map((r) => r.repo),
  };
}
