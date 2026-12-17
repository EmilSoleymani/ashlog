import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { ProgressSchema, progress } from "./board-view.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issues, runs } from "./db/schema.ts";
import { openBlockers } from "./issue-rows.ts";
import { getIssue, type Issue, IssueSchema, isClosed, issueFields, withKeys } from "./issues.ts";

/** One row of an issue's tree (the epic page's Tickets view). */
export const IssueTreeRowSchema = IssueSchema.pick({
  key: true,
  type: true,
  title: true,
  status: true,
  statusCategory: true,
  blocked: true,
  claim: true,
}).extend({
  /** False once it is closed (Done or Canceled). */
  open: z.boolean(),
  /** The keys of the open issues it is blocked by; empty unless it is Blocked. */
  blockedBy: z.array(z.string()),
  /** Its sub-issues (direct children only). */
  subIssues: ProgressSchema,
  /** The harness of the agent run that holds it; null unless an agent does. */
  claimHarness: z.string().nullable(),
});
export type IssueTreeRow = z.infer<typeof IssueTreeRowSchema>;

export const IssueTreeSchema = z.object({
  /** The issue's direct children in key order, each with its own children. */
  children: z.array(IssueTreeRowSchema.extend({ children: z.array(IssueTreeRowSchema) })),
});
export type IssueTree = z.infer<typeof IssueTreeSchema>;

function childrenOf(db: Database, parentIds: number[]): Issue[] {
  if (!parentIds.length) return [];
  const rows = db
    .select(issueFields)
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(and(inArray(issues.parentId, parentIds), isNull(issues.archivedAt)))
    .orderBy(asc(issues.number))
    .all();
  return withKeys(db, rows);
}

/**
 * An issue's children and their children, archived ones left out: the whole
 * tree under an epic, since the hierarchy stops at three levels (ADR 0002).
 */
export function getIssueTree(db: Database, ref: string | number): IssueTree {
  const issue = getIssue(db, ref);
  const children = childrenOf(db, [issue.id]);
  const grandchildren = childrenOf(
    db,
    children.map((c) => c.id),
  );
  const all = [...children, ...grandchildren];
  const blockers = openBlockers(
    db,
    all.filter((i) => i.blocked).map((i) => i.id),
  );
  const runIds = all.flatMap((i) => (i.claim?.runId == null ? [] : [i.claim.runId]));
  const harnesses = new Map(
    runIds.length
      ? db
          .select({ id: runs.id, harness: runs.harness })
          .from(runs)
          .where(inArray(runs.id, runIds))
          .all()
          .map((r) => [r.id, r.harness])
      : [],
  );
  const under = (parent: Issue) => grandchildren.filter((g) => g.parentKey === parent.key);
  const row = (i: Issue, below: Issue[]): IssueTreeRow =>
    IssueTreeRowSchema.parse({
      ...i,
      open: !isClosed(i),
      blockedBy: blockers.get(i.id) ?? [],
      subIssues: progress(below),
      claimHarness: i.claim?.runId == null ? null : (harnesses.get(i.claim.runId) ?? null),
    });
  return {
    children: children.map((c) => ({
      ...row(c, under(c)),
      children: under(c).map((g) => row(g, [])),
    })),
  };
}
