// What the API shows of a pull request Ashlog holds, and the pull requests
// linked to each issue (CONTEXT.md: Linked pull request). Kept apart from
// pull-requests.ts so issues.ts can read it.
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db/index.ts";
import {
  agents,
  CI_ROLLUP_STATES,
  issues,
  PULL_REQUEST_STATES,
  pullRequestLinks,
  pullRequests,
  REVIEW_DECISIONS,
  runs,
} from "./db/schema.ts";
import { notFound } from "./errors.ts";
import { notSyncedSince } from "./github-health.ts";

type Row = typeof pullRequests.$inferSelect;

export const CiRollupSchema = z.object({
  /** failing when anything fails, else pending when anything is unfinished; none without any CI. */
  state: z.enum(CI_ROLLUP_STATES),
  /** The names of the failing check runs and status contexts, sorted. */
  failing: z.array(z.string()),
  /** True when it leaves out check runs, because a fine-grained token can't read them. */
  statusesOnly: z.boolean(),
});
export type CiRollup = z.infer<typeof CiRollupSchema>;

export const PullRequestSchema = z.object({
  id: z.number().int(),
  /** owner/name. */
  repo: z.string(),
  number: z.number().int(),
  url: z.string(),
  /** Null, like the fields below it, until Ashlog first sees it on GitHub. */
  state: z.enum(PULL_REQUEST_STATES).nullable(),
  title: z.string().nullable(),
  branch: z.string().nullable(),
  headSha: z.string().nullable(),
  /** The GitHub login that opened it. */
  author: z.string().nullable(),
  /** The agent whose run handed it back or linked it, else the one its `Ashlog-Run` trailer names; null when no run tells. */
  agent: z.string().nullable(),
  /** changes_requested while any reviewer's request stands, else approved once one approved; null before that. */
  reviewDecision: z.enum(REVIEW_DECISIONS).nullable(),
  /** The CI rollup of its head commit; null until Ashlog has read that commit's CI. */
  ci: CiRollupSchema.nullable(),
  /**
   * Set while Ashlog can't follow it (its connection broke or is gone, or no
   * board watches its repo): the fields above are what GitHub last said, then.
   */
  notSyncedSince: z.string().nullable(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;

/** A changes-requested review of a pull request (ADR 0007: needs rework). */
export const ChangeRequestSchema = z.object({
  /** The review's page on GitHub. */
  url: z.string(),
  /** The GitHub login that wrote it; null for a deleted account. */
  author: z.string().nullable(),
  /** The review's own text, in Markdown; its line comments are on GitHub. */
  body: z.string(),
  submittedAt: z.string(),
});
export type ChangeRequest = z.infer<typeof ChangeRequestSchema>;

/** A change request a run is to address, and the pull request it is on. */
export const ReworkReviewSchema = ChangeRequestSchema.extend({ pullRequest: z.string() });
export type ReworkReview = z.infer<typeof ReworkReviewSchema>;

/** The change requests stored on a row, oldest first. */
export const changeRequestsOf = (row: Pick<Row, "changesRequested">): ChangeRequest[] =>
  JSON.parse(row.changesRequested ?? "[]");

/**
 * Needs rework (CONTEXT.md), computed on every read: the latest change request
 * on an open linked pull request is newer than the issue's last done hand-back.
 * An issue never handed back done needs rework from its first one.
 */
export const needsRework = sql<number>`exists (select 1 from pull_request_links l
  join pull_requests p on p.id = l.pull_request_id
  where l.issue_id = ${issues.id} and l.removed_at is null and p.state in ('open', 'draft')
    and p.changes_requested_at > coalesce(${issues.doneHandedBackAt}, ''))`;

/** The change requests that make an issue need rework, oldest first; empty when it does not. */
export function reworkReviews(
  db: Database,
  issueId: number,
  doneHandedBackAt: string | null,
): ReworkReview[] {
  return db
    .select({ url: pullRequests.url, changesRequested: pullRequests.changesRequested })
    .from(pullRequestLinks)
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestLinks.pullRequestId))
    .where(
      and(
        eq(pullRequestLinks.issueId, issueId),
        isNull(pullRequestLinks.removedAt),
        inArray(pullRequests.state, ["open", "draft"]),
      ),
    )
    .all()
    .flatMap((row) => changeRequestsOf(row).map((r) => ({ ...r, pullRequest: row.url })))
    .filter((r) => r.submittedAt > (doneHandedBackAt ?? ""))
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
}

/** The rollup stored on a row, whichever commit it is for. */
export function ciRollupOf(row: Row): CiRollup | null {
  if (row.ciState === null) return null;
  return {
    state: row.ciState,
    failing: JSON.parse(row.ciFailing ?? "[]"),
    statusesOnly: row.ciStatusesOnly ?? false,
  };
}

/** The agent behind each pull request (ADR 0007), by id; one that no run tells the agent of is left out. */
function agentsBehind(db: Database, rows: Row[]): Map<number, string> {
  const byRow = new Map<number, string>();
  const trailerRuns = [...new Set(rows.flatMap((r) => (r.runId === null ? [] : [r.runId])))];
  const byRun = new Map(
    trailerRuns.length === 0
      ? []
      : db
          .select({ runId: runs.id, agent: agents.name })
          .from(runs)
          .innerJoin(agents, eq(agents.id, runs.agentId))
          .where(inArray(runs.id, trailerRuns))
          .all()
          .map((r) => [r.runId, r.agent] as const),
  );
  for (const row of rows) {
    const agent = row.runId === null ? undefined : byRun.get(row.runId);
    if (agent !== undefined) byRow.set(row.id, agent);
  }
  // Oldest link first, so the latest run to touch a pull request wins, also over its trailer.
  const links = db
    .select({ id: pullRequestLinks.pullRequestId, agent: agents.name })
    .from(pullRequestLinks)
    .innerJoin(runs, eq(runs.id, pullRequestLinks.runId))
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .where(
      and(
        inArray(pullRequestLinks.pullRequestId, [...new Set(rows.map((r) => r.id))]),
        isNull(pullRequestLinks.removedAt),
      ),
    )
    .orderBy(asc(pullRequestLinks.createdAt), asc(pullRequestLinks.runId))
    .all();
  for (const { id, agent } of links) byRow.set(id, agent);
  return byRow;
}

/** Turns rows into what the API shows; what needs other tables is read once for all of them. */
function toPullRequests(db: Database, rows: Row[]): PullRequest[] {
  if (rows.length === 0) return [];
  const behind = agentsBehind(db, rows);
  const unsynced = notSyncedSince(db);
  return rows.map((row) => toPullRequest(row, behind.get(row.id) ?? null, unsynced(row)));
}

function toPullRequest(row: Row, agent: string | null, notSyncedSince: string | null): PullRequest {
  const { id, repo, number, url, state, title, branch, headSha, author, reviewDecision } = row;
  // A rollup of an earlier head says nothing about this one.
  const ci = row.ciSha !== null && row.ciSha === headSha ? ciRollupOf(row) : null;
  return {
    id,
    repo,
    number,
    url,
    state,
    title,
    branch,
    headSha,
    author,
    agent,
    reviewDecision,
    ci,
    notSyncedSince,
  };
}

/** The pull request row for owner/name (case-insensitive) and number, if Ashlog has one. */
export const findPullRequestRow = (db: Database, repo: string, number: number): Row | undefined =>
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

/** The pull request Ashlog holds for a repo and number, linked to an issue or not. */
export function getPullRequest(db: Database, repo: string, number: number): PullRequest {
  const row = findPullRequestRow(db, repo, number);
  if (!row) {
    throw notFound(
      `Ashlog has no pull request ${repo}#${number}.`,
      "It holds the pull requests of watched repos and those linked to an issue.",
    );
  }
  return toPullRequests(db, [row])[0] as PullRequest;
}

/** The pull requests linked to each issue, oldest link first, keyed by issue id. */
export function linkedPullRequestsByIssue(
  db: Database,
  issueIds: number[],
): Map<number, PullRequest[]> {
  const byIssue = new Map<number, PullRequest[]>();
  if (issueIds.length === 0) return byIssue;
  const rows = db
    .select({ issueId: pullRequestLinks.issueId, row: pullRequests })
    .from(pullRequestLinks)
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestLinks.pullRequestId))
    .where(and(inArray(pullRequestLinks.issueId, issueIds), isNull(pullRequestLinks.removedAt)))
    .orderBy(asc(pullRequestLinks.createdAt), asc(pullRequests.url))
    .all();
  const pulls = toPullRequests(
    db,
    rows.map((r) => r.row),
  );
  rows.forEach(({ issueId }, i) => {
    byIssue.set(issueId, [...(byIssue.get(issueId) ?? []), pulls[i] as PullRequest]);
  });
  return byIssue;
}

/** The ids of the issues a pull request is linked to. */
export const linkedIssueIds = (db: Database, pullRequestId: number): number[] =>
  db
    .select({ issueId: pullRequestLinks.issueId })
    .from(pullRequestLinks)
    .where(
      and(eq(pullRequestLinks.pullRequestId, pullRequestId), isNull(pullRequestLinks.removedAt)),
    )
    .all()
    .map((l) => l.issueId);

/** A repo's open (or draft) pull requests that are linked to an issue, with their head commit. */
export function openLinkedHeads(
  db: Database,
  repo: string,
): { id: number; number: number; headSha: string }[] {
  return db
    .selectDistinct({
      id: pullRequests.id,
      number: pullRequests.number,
      headSha: sql<string>`${pullRequests.headSha}`,
    })
    .from(pullRequests)
    .innerJoin(pullRequestLinks, eq(pullRequestLinks.pullRequestId, pullRequests.id))
    .where(
      and(
        eq(sql`lower(${pullRequests.repo})`, repo.toLowerCase()),
        inArray(pullRequests.state, ["open", "draft"]),
        isNotNull(pullRequests.headSha),
        isNull(pullRequestLinks.removedAt),
      ),
    )
    .orderBy(asc(pullRequests.number))
    .all();
}
