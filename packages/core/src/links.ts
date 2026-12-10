import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issueLinks, issues } from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { ConciseIssueSchema } from "./issue-list.ts";
import { getIssue, type Issue, isClosed, issueFields, parse, withKeys } from "./issues.ts";

export const AddBlockerSchema = z.object({
  /** The blocking issue's key or id, on any board. */
  blocker: z.union([z.string().min(1), z.number().int()]),
});
export type AddBlockerInput = z.input<typeof AddBlockerSchema>;

/** An issue on the other end of a blocked-by link. */
export const LinkedIssueSchema = ConciseIssueSchema.extend({
  /** False once it is closed (Done or Canceled). */
  open: z.boolean(),
});
export type LinkedIssue = z.infer<typeof LinkedIssueSchema>;

function linked(db: Database, from: "issueId" | "blockerId", id: number): LinkedIssue[] {
  const other = from === "issueId" ? issueLinks.blockerId : issueLinks.issueId;
  const rows = db
    .select(issueFields)
    .from(issueLinks)
    .innerJoin(issues, eq(issues.id, other))
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(eq(issueLinks[from], id))
    .orderBy(asc(boards.key), asc(issues.number))
    .all();
  return withKeys(db, rows).map((i) => ({ ...ConciseIssueSchema.parse(i), open: !isClosed(i) }));
}

/** What an issue is blocked by and what it blocks, in key order. */
export function linkedIssues(db: Database, issue: Pick<Issue, "id">) {
  return { blockedBy: linked(db, "issueId", issue.id), blocks: linked(db, "blockerId", issue.id) };
}

function blockerIds(db: Database, id: number): number[] {
  return db
    .select({ id: issueLinks.blockerId })
    .from(issueLinks)
    .where(eq(issueLinks.issueId, id))
    .all()
    .map((r) => r.id);
}

/** The chain of blocked-by links from `from` to `to`, both included, if there is one. */
function chain(db: Database, from: number, to: number): number[] | undefined {
  const seen = new Set<number>();
  const walk = (at: number): number[] | undefined => {
    if (at === to) return [at];
    if (seen.has(at)) return undefined;
    seen.add(at);
    for (const next of blockerIds(db, at)) {
      const rest = walk(next);
      if (rest) return [at, ...rest];
    }
    return undefined;
  };
  return walk(from);
}

function ancestorIds(db: Database, issue: Issue): Set<number> {
  const ids = new Set<number>();
  for (let at = issue; at.parentKey !== null; ) {
    at = getIssue(db, at.parentKey);
    ids.add(at.id);
  }
  return ids;
}

/** Refuses a link that would form a cycle or join an issue to its own ancestor or descendant. */
function checkLink(db: Database, issue: Issue, blocker: Issue): void {
  const loop = chain(db, blocker.id, issue.id);
  if (loop) {
    const path = [issue.id, ...loop].map((id) => getIssue(db, id).key).join(" > ");
    throw new AshlogError(
      "link_cycle",
      `${issue.key} cannot be blocked by ${blocker.key}: that forms a cycle (${path}, each blocked by the next).`,
      "Remove one of the links in that path first.",
    );
  }
  const [up, down] = ancestorIds(db, issue).has(blocker.id)
    ? [blocker, issue]
    : ancestorIds(db, blocker).has(issue.id)
      ? [issue, blocker]
      : [];
  if (up && down) {
    throw new AshlogError(
      "link_invalid",
      `${down.key} sits under ${up.key}, so neither can be blocked by the other.`,
      "Parent and child already say how they relate; link issues outside that hierarchy.",
    );
  }
}

function record(
  db: Database,
  actor: Actor,
  issue: Issue,
  blocker: Issue,
  added: boolean,
  now: Date,
) {
  const at = now.toISOString();
  const pair = (key: string) => (added ? { from: null, to: key } : { from: key, to: null });
  const verb = added ? "added" : "removed";
  recordActivity(db, actor, {
    boardId: getBoardRow(db, issue.boardKey).id,
    issueId: issue.id,
    action: `issue.blocker_${verb}`,
    changes: { blockedBy: pair(blocker.key) },
    at,
  });
  recordActivity(db, actor, {
    boardId: getBoardRow(db, blocker.boardKey).id,
    issueId: blocker.id,
    action: `issue.blocking_${verb}`,
    changes: { blocks: pair(issue.key) },
    at,
  });
}

/**
 * Records that `ref` is blocked by another issue, on any board. Neither issue's
 * version changes; the link shows in both issues' activity. Adding a link that
 * already exists changes nothing.
 */
export function addBlocker(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: AddBlockerInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const { blocker: blockerRef } = parse(AddBlockerSchema, input, "Send { blocker: key or id }.");
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    insertBlocker(db, actor, issue, getIssue(db, blockerRef), now);
    return getIssue(db, issue.id);
  });
}

/**
 * The body of addBlocker, inside a transaction the caller opened: checks the
 * held-issue limit, refuses cycles and links across one hierarchy, and records
 * the link in both issues' activity. An existing link changes nothing.
 */
export function insertBlocker(
  db: Database,
  actor: Actor,
  issue: Issue,
  blocker: Issue,
  now: Date,
): void {
  checkWrite(db, actor, { kind: "link", issue, blocker });
  if (blockerIds(db, issue.id).includes(blocker.id)) return;
  checkLink(db, issue, blocker);
  db.insert(issueLinks)
    .values({ issueId: issue.id, blockerId: blocker.id, createdAt: now.toISOString() })
    .run();
  record(db, actor, issue, blocker, true, now);
}

/** Removes the link saying `ref` is blocked by `blockerRef`. */
export function removeBlocker(
  db: Database,
  actor: Actor,
  ref: string | number,
  blockerRef: string | number,
  now = new Date(),
): Issue {
  checkActor(actor);
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    const blocker = getIssue(db, blockerRef);
    checkWrite(db, actor, { kind: "link", issue, blocker });
    const where = and(eq(issueLinks.issueId, issue.id), eq(issueLinks.blockerId, blocker.id));
    if (db.delete(issueLinks).where(where).returning().all().length === 0) {
      throw notFound(
        `${issue.key} is not blocked by ${blocker.key}.`,
        `See what it is blocked by with GET /issues/${issue.key}.`,
      );
    }
    record(db, actor, issue, blocker, false, now);
    return getIssue(db, issue.id);
  });
}
