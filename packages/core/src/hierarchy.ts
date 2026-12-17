import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { type ActivityAction, type Changes, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { type Database, transact } from "./db/index.ts";
import { boards, columns, issues, STATUS_CATEGORIES } from "./db/schema.ts";
import { conflict } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { type ConciseIssue, ConciseIssueSchema } from "./issue-list.ts";
import { getIssue, type Issue, IssueSchema, issueFields, parse, withKeys } from "./issues.ts";
import { LinkedIssueSchema, linkedIssues } from "./links.ts";
import { checkParent } from "./parent-rules.ts";

export const SetParentSchema = z.object({
  /** The new parent's key or id, or null to clear the parent. */
  parent: z.union([z.string().min(1), z.number().int()]).nullable(),
  if_version: z.number().int().min(1).optional(),
});
export type SetParentInput = z.input<typeof SetParentSchema>;

/** The status categories epic progress counts: every one but Canceled. */
const COUNTED = STATUS_CATEGORIES.filter((c) => c !== "canceled");

export const EpicProgressSchema = z.object({
  /** Direct children, canceled ones left out. */
  total: z.number().int(),
  done: z.number().int(),
  /** Direct children that are Canceled, which total leaves out. */
  canceled: z.number().int(),
  byCategory: z.object(
    Object.fromEntries(COUNTED.map((c) => [c, z.number().int()])) as Record<
      (typeof COUNTED)[number],
      z.ZodNumber
    >,
  ),
});
export type EpicProgress = z.infer<typeof EpicProgressSchema>;

export const IssueDetailSchema = IssueSchema.extend({
  /** The issues directly under this one, in key order. */
  children: z.array(ConciseIssueSchema),
  /** Only for an epic: its direct children counted by status category. */
  epicProgress: EpicProgressSchema.nullable(),
  /** The issues it is blocked by, open or closed, in key order. */
  blockedBy: z.array(LinkedIssueSchema),
  /** The issues blocked by it, in key order. */
  blocks: z.array(LinkedIssueSchema),
});
export type IssueDetail = z.infer<typeof IssueDetailSchema>;

function childrenOf(db: Database, issue: Issue): Issue[] {
  const rows = db
    .select(issueFields)
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(eq(issues.parentId, issue.id))
    .orderBy(asc(issues.number))
    .all();
  return withKeys(db, rows);
}

/** An issue with its children and, for an epic, its epic progress. */
export function getIssueDetail(db: Database, ref: string | number): IssueDetail {
  const issue = getIssue(db, ref);
  const children = childrenOf(db, issue);
  let epicProgress: EpicProgress | null = null;
  if (issue.type === "epic") {
    const byCategory = Object.fromEntries(COUNTED.map((c) => [c, 0])) as EpicProgress["byCategory"];
    for (const child of children) {
      if (child.statusCategory !== "canceled") byCategory[child.statusCategory] += 1;
    }
    const total = COUNTED.reduce((sum, c) => sum + byCategory[c], 0);
    const canceled = children.filter((c) => c.statusCategory === "canceled").length;
    epicProgress = { total, done: byCategory.done, canceled, byCategory };
  }
  return {
    ...issue,
    children: children.map((c): ConciseIssue => ConciseIssueSchema.parse(c)),
    epicProgress,
    ...linkedIssues(db, issue),
  };
}

/**
 * Sets or clears an issue's parent. The change is recorded on the issue and on
 * both its old and new parent.
 */
export function setParent(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: SetParentInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const hint = "Send { parent: key or id } to set the parent, or { parent: null } to clear it.";
  const { parent: parentRef, if_version: ifVersion } = parse(SetParentSchema, input, hint);
  return transact(db, () => {
    const issue = getIssue(db, ref);
    if (ifVersion !== undefined && ifVersion !== issue.version) {
      throw conflict(
        `Issue ${issue.key} is at version ${issue.version}, not ${ifVersion}.`,
        "Someone changed it since you read it. Check `current`, then retry with its version.",
        issue,
      );
    }
    const parent = parentRef === null ? null : getIssue(db, parentRef);
    checkWrite(db, actor, { kind: "parent", issue, parent });
    if (parent) checkParent(db, issue, parent);
    const to = parent?.key ?? null;
    if (to === issue.parentKey) return issue;
    const updatedAt = now.toISOString();
    db.update(issues)
      .set({ parentId: parent?.id ?? null, version: issue.version + 1, updatedAt })
      .where(eq(issues.id, issue.id))
      .run();
    const boardId = getBoardRow(db, issue.boardKey).id;
    const record = (issueId: number, action: ActivityAction, changes: Changes) =>
      recordActivity(db, actor, { boardId, issueId, action, changes, at: updatedAt });
    record(issue.id, "issue.parent_changed", { parent: { from: issue.parentKey, to } });
    if (issue.parentKey !== null) {
      record(getIssue(db, issue.parentKey).id, "issue.child_removed", {
        child: { from: issue.key, to: null },
      });
    }
    if (parent) record(parent.id, "issue.child_added", { child: { from: null, to: issue.key } });
    return getIssue(db, issue.id);
  });
}
