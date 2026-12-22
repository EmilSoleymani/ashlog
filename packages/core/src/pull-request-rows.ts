// What the API shows of a pull request Ashlog holds, and the pull requests
// linked to each issue (CONTEXT.md: Linked pull request). Kept apart from
// pull-requests.ts so issues.ts can read it.
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db/index.ts";
import {
  CI_ROLLUP_STATES,
  PULL_REQUEST_STATES,
  pullRequestLinks,
  pullRequests,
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
  /** The CI rollup of its head commit; null until Ashlog has read that commit's CI. */
  ci: CiRollupSchema.nullable(),
  /**
   * Set while Ashlog can't follow it (its connection broke or is gone, or no
   * board watches its repo): the fields above are what GitHub last said, then.
   */
  notSyncedSince: z.string().nullable(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;

/** The rollup stored on a row, whichever commit it is for. */
export function ciRollupOf(row: Row): CiRollup | null {
  if (row.ciState === null) return null;
  return {
    state: row.ciState,
    failing: JSON.parse(row.ciFailing ?? "[]"),
    statusesOnly: row.ciStatusesOnly ?? false,
  };
}

function toPullRequest(row: Row, unsynced: (row: Row) => string | null): PullRequest {
  const { id, repo, number, url, state, title, branch, headSha, author } = row;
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
    ci,
    notSyncedSince: unsynced(row),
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
  return toPullRequest(row, notSyncedSince(db));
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
  if (rows.length === 0) return byIssue;
  const unsynced = notSyncedSince(db);
  for (const { issueId, row } of rows)
    byIssue.set(issueId, [...(byIssue.get(issueId) ?? []), toPullRequest(row, unsynced)]);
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
