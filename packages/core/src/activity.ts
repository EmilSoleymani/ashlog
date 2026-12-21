import { and, desc, eq, lt, type SQL } from "drizzle-orm";
import { z } from "zod";
import { type Actor, ActorSchema } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { ACTIVITY_ACTIONS, activity, boards, issues } from "./db/schema.ts";
import { validationFailed } from "./errors.ts";
import { getIssue } from "./issues.ts";
import { liveEventFor, publishChange } from "./live.ts";

export { ACTIVITY_ACTIONS };
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

/** Activity pages hold this many entries, newest first. */
export const ACTIVITY_PAGE_SIZE = 25;

const ChangeSchema = z.object({ from: z.unknown(), to: z.unknown() });
export type Changes = Record<string, z.infer<typeof ChangeSchema>>;

export const ActivitySchema = z.object({
  id: z.number().int(),
  action: z.enum(ACTIVITY_ACTIONS),
  /** The issue's current key, when the change was to an issue. */
  issueKey: z.string().nullable(),
  /** The column, when the change was to a column. */
  columnId: z.number().int().nullable(),
  /** The label, when the change was to a label or to an issue's labels. */
  labelId: z.number().int().nullable(),
  /** The comment, when a comment was added or edited. */
  commentId: z.number().int().nullable(),
  /** The epic note, when one was added or edited. */
  noteId: z.number().int().nullable(),
  /** The notification channel, when one was added, updated or removed. */
  channelId: z.number().int().nullable(),
  /** The question, when one was asked. */
  questionId: z.number().int().nullable(),
  /** The pull request, when one was linked to the issue or changed on GitHub. */
  pullRequestId: z.number().int().nullable(),
  changes: z.record(z.string(), ChangeSchema),
  actor: ActorSchema,
  createdAt: z.string(),
});
export type Activity = z.infer<typeof ActivitySchema>;

export const ActivityPageSchema = z.object({
  activity: z.array(ActivitySchema),
  nextCursor: z.string().nullable(),
});
export type ActivityPage = z.infer<typeof ActivityPageSchema>;

/** The fields that differ between `before` and `after`, as { from, to } pairs. */
export function diff<T extends object>(before: T, after: T, fields: readonly (keyof T)[]): Changes {
  const changes: Changes = {};
  for (const field of fields) {
    if (before[field] !== after[field]) {
      changes[String(field)] = { from: before[field], to: after[field] };
    }
  }
  return changes;
}

/** Every field of a new thing, as changes from nothing. */
export function created<T extends object>(after: T, fields: readonly (keyof T)[]): Changes {
  return Object.fromEntries(fields.map((f) => [String(f), { from: null, to: after[f] }]));
}

interface ActivityEntry {
  boardId: number;
  issueId?: number;
  columnId?: number;
  labelId?: number;
  commentId?: number;
  noteId?: number;
  channelId?: number;
  questionId?: number;
  pullRequestId?: number;
  action: ActivityAction;
  changes: Changes;
  at: string;
}

/** Appends one activity entry. Call it inside the write's transaction. */
export function recordActivity(db: Database, actor: Actor, entry: ActivityEntry): void {
  db.insert(activity)
    .values({
      boardId: entry.boardId,
      issueId: entry.issueId ?? null,
      columnId: entry.columnId ?? null,
      labelId: entry.labelId ?? null,
      commentId: entry.commentId ?? null,
      noteId: entry.noteId ?? null,
      channelId: entry.channelId ?? null,
      questionId: entry.questionId ?? null,
      pullRequestId: entry.pullRequestId ?? null,
      action: entry.action,
      changes: JSON.stringify(entry.changes),
      actorKind: actor.kind,
      actorId: actor.id,
      runId: actor.kind === "agent" ? (actor.runId ?? null) : null,
      createdAt: entry.at,
    })
    .run();
  publishChange(db, {
    event: liveEventFor(entry.action),
    boardId: entry.boardId,
    issueId: entry.issueId,
  });
}

/** A stored actor, with its run when an agent made the change. */
export function toActor(row: { actorKind: Actor["kind"]; actorId: string; runId: number | null }) {
  const actor: Actor = { kind: row.actorKind, id: row.actorId };
  if (row.runId !== null) actor.runId = row.runId;
  return actor;
}

/** Reads a page cursor: the id of the last entry of the previous page. */
export function parseCursor(
  cursor: string | undefined,
  what = "activity",
  start = "the newest entries",
): number | undefined {
  if (cursor === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(cursor)) {
    throw validationFailed(
      `"${cursor}" is not ${/^[aeiou]/.test(what) ? "an" : "a"} ${what} cursor.`,
      `Pass back the nextCursor of the previous page, or leave it out for ${start}.`,
    );
  }
  return Number(cursor);
}

function page(db: Database, where: SQL | undefined, cursor: string | undefined): ActivityPage {
  const before = parseCursor(cursor);
  const rows = db
    .select({
      id: activity.id,
      action: activity.action,
      boardKey: boards.key,
      number: issues.number,
      columnId: activity.columnId,
      labelId: activity.labelId,
      commentId: activity.commentId,
      noteId: activity.noteId,
      channelId: activity.channelId,
      questionId: activity.questionId,
      pullRequestId: activity.pullRequestId,
      changes: activity.changes,
      actorKind: activity.actorKind,
      actorId: activity.actorId,
      runId: activity.runId,
      createdAt: activity.createdAt,
    })
    .from(activity)
    .leftJoin(issues, eq(activity.issueId, issues.id))
    .leftJoin(boards, eq(issues.boardId, boards.id))
    .where(before === undefined ? where : and(where, lt(activity.id, before)))
    .orderBy(desc(activity.id))
    .limit(ACTIVITY_PAGE_SIZE + 1)
    .all();
  const more = rows.length > ACTIVITY_PAGE_SIZE;
  const entries = rows.slice(0, ACTIVITY_PAGE_SIZE).map((r) => ({
    id: r.id,
    action: r.action,
    issueKey: r.boardKey && r.number ? `${r.boardKey}-${r.number}` : null,
    columnId: r.columnId,
    labelId: r.labelId,
    commentId: r.commentId,
    noteId: r.noteId,
    channelId: r.channelId,
    questionId: r.questionId,
    pullRequestId: r.pullRequestId,
    changes: JSON.parse(r.changes) as Changes,
    actor: toActor(r),
    createdAt: r.createdAt,
  }));
  const last = entries.at(-1);
  return { activity: entries, nextCursor: more && last ? String(last.id) : null };
}

/** An issue's activity, newest first, a page at a time. */
export function listIssueActivity(db: Database, ref: string | number, cursor?: string) {
  return page(db, eq(activity.issueId, getIssue(db, ref).id), cursor);
}

/** Everything that changed on a board, its columns and its issues, newest first. */
export function listBoardActivity(db: Database, boardKey: string, cursor?: string) {
  return page(db, eq(activity.boardId, getBoardRow(db, boardKey).id), cursor);
}
