import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { parseCursor, recordActivity, toActor } from "./activity.ts";
import { type Actor, ActorSchema } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { comments } from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { getIssue, type Issue, parse } from "./issues.ts";
import { sessionLinks } from "./runs.ts";

/** Comment pages hold this many comments, oldest first. */
export const COMMENT_PAGE_SIZE = 25;

const BODY_MAX = 65_536;
const HINT = `A comment body is Markdown, 1-${BODY_MAX} characters, not only whitespace.`;

export const commentBody = z
  .string()
  .max(BODY_MAX)
  .refine((b) => b.trim().length > 0, "must not be empty");

export const CommentSchema = z.object({
  id: z.number().int(),
  /** The key of the issue it is on. */
  issueKey: z.string(),
  /** Markdown. */
  body: z.string(),
  /** Who wrote it; only they may edit it. An agent's comment carries its run. */
  actor: ActorSchema,
  /** The session link of the agent run that wrote it, or null for a person. */
  sessionLink: z.string().nullable(),
  createdAt: z.string(),
  /** When it was last edited, or null if never. */
  editedAt: z.string().nullable(),
});
export type Comment = z.infer<typeof CommentSchema>;

export const CommentPageSchema = z.object({
  comments: z.array(CommentSchema),
  nextCursor: z.string().nullable(),
});
export type CommentPage = z.infer<typeof CommentPageSchema>;

export const AddCommentSchema = z.object({ body: commentBody });
export type AddCommentInput = z.input<typeof AddCommentSchema>;

export const EditCommentSchema = z.object({ body: commentBody });
export type EditCommentInput = z.input<typeof EditCommentSchema>;

type CommentRow = typeof comments.$inferSelect;

function toComments(db: Database, issue: Issue, rows: CommentRow[]): Comment[] {
  const links = sessionLinks(
    db,
    rows.flatMap((r) => (r.runId === null ? [] : [r.runId])),
  );
  return rows.map((row) => ({
    id: row.id,
    issueKey: issue.key,
    body: row.body,
    actor: toActor(row),
    sessionLink: row.runId === null ? null : (links.get(row.runId) ?? null),
    createdAt: row.createdAt,
    editedAt: row.editedAt,
  }));
}

function toComment(db: Database, issue: Issue, row: CommentRow): Comment {
  const [comment] = toComments(db, issue, [row]);
  if (!comment) throw new Error("unreachable");
  return comment;
}

/** An issue's comments, oldest first, a page at a time. */
export function listComments(db: Database, ref: string | number, cursor?: string): CommentPage {
  const issue = getIssue(db, ref);
  const after = parseCursor(cursor, "comment", "the oldest comments");
  const onIssue = eq(comments.issueId, issue.id);
  const rows = db
    .select()
    .from(comments)
    .where(after === undefined ? onIssue : and(onIssue, gt(comments.id, after)))
    .orderBy(asc(comments.id))
    .limit(COMMENT_PAGE_SIZE + 1)
    .all();
  const page = toComments(db, issue, rows.slice(0, COMMENT_PAGE_SIZE));
  const last = page.at(-1);
  return {
    comments: page,
    nextCursor: rows.length > COMMENT_PAGE_SIZE && last ? String(last.id) : null,
  };
}

/** Every comment on an issue made after `since` (all of them when null), oldest first. */
export function commentsSince(db: Database, issue: Issue, since: string | null): Comment[] {
  const onIssue = eq(comments.issueId, issue.id);
  const rows = db
    .select()
    .from(comments)
    .where(since === null ? onIssue : and(onIssue, gt(comments.createdAt, since)))
    .orderBy(asc(comments.id))
    .all();
  return toComments(db, issue, rows);
}

/** Adds a comment to an issue. It records activity but leaves the issue itself unchanged. */
export function addComment(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: AddCommentInput,
  now = new Date(),
): Comment {
  checkWrite(db, actor, { kind: "comment" });
  const parsed = parse(AddCommentSchema, input, HINT);
  const at = now.toISOString();
  return db.transaction(() => insertComment(db, actor, getIssue(db, ref), parsed.body, at));
}

/** Writes a checked comment body and its activity; call it inside the write's transaction. */
export function insertComment(
  db: Database,
  actor: Actor,
  issue: Issue,
  body: string,
  at: string,
): Comment {
  const row = db
    .insert(comments)
    .values({
      issueId: issue.id,
      body,
      actorKind: actor.kind,
      actorId: actor.id,
      runId: actor.kind === "agent" ? (actor.runId ?? null) : null,
      createdAt: at,
    })
    .returning()
    .get();
  recordActivity(db, actor, {
    boardId: getBoardRow(db, issue.boardKey).id,
    issueId: issue.id,
    commentId: row.id,
    action: "comment.added",
    changes: { body: { from: null, to: row.body } },
    at,
  });
  return toComment(db, issue, row);
}

/** Changes a comment's body. Only its author may; the edit sets its edited-at time. */
export function editComment(
  db: Database,
  actor: Actor,
  ref: string | number,
  commentId: number,
  input: EditCommentInput,
  now = new Date(),
): Comment {
  checkWrite(db, actor, { kind: "comment" });
  const parsed = parse(EditCommentSchema, input, HINT);
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    const row = db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.issueId, issue.id)))
      .get();
    if (!row) {
      throw notFound(
        `Issue ${issue.key} has no comment ${commentId}.`,
        `List its comments with GET /issues/${issue.key}/comments.`,
      );
    }
    if (row.actorKind !== actor.kind || row.actorId !== actor.id) {
      throw new AshlogError(
        "comment_not_author",
        `Comment ${commentId} on ${issue.key} was written by someone else.`,
        "Only a comment's author can edit it. Add a new comment instead.",
      );
    }
    if (row.body === parsed.body) return toComment(db, issue, row);
    const at = now.toISOString();
    const updated = { ...row, body: parsed.body, editedAt: at };
    db.update(comments)
      .set({ body: updated.body, editedAt: at })
      .where(eq(comments.id, row.id))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      commentId: row.id,
      action: "comment.edited",
      changes: { body: { from: row.body, to: updated.body } },
      at,
    });
    return toComment(db, issue, updated);
  });
}
