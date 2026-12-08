import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { parseCursor, recordActivity } from "./activity.ts";
import { type Actor, ActorSchema, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { comments } from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import { getIssue, type Issue, parse } from "./issues.ts";

/** Comment pages hold this many comments, oldest first. */
export const COMMENT_PAGE_SIZE = 25;

const BODY_MAX = 65_536;
const HINT = `A comment body is Markdown, 1-${BODY_MAX} characters, not only whitespace.`;

const body = z
  .string()
  .max(BODY_MAX)
  .refine((b) => b.trim().length > 0, "must not be empty");

export const CommentSchema = z.object({
  id: z.number().int(),
  /** The key of the issue it is on. */
  issueKey: z.string(),
  /** Markdown. */
  body: z.string(),
  /** Who wrote it; only they may edit it. */
  actor: ActorSchema,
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

export const AddCommentSchema = z.object({ body });
export type AddCommentInput = z.input<typeof AddCommentSchema>;

export const EditCommentSchema = z.object({ body });
export type EditCommentInput = z.input<typeof EditCommentSchema>;

type CommentRow = typeof comments.$inferSelect;

function toComment(issue: Issue, row: CommentRow): Comment {
  return {
    id: row.id,
    issueKey: issue.key,
    body: row.body,
    actor: { kind: row.actorKind, id: row.actorId },
    createdAt: row.createdAt,
    editedAt: row.editedAt,
  };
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
  const page = rows.slice(0, COMMENT_PAGE_SIZE).map((r) => toComment(issue, r));
  const last = page.at(-1);
  return {
    comments: page,
    nextCursor: rows.length > COMMENT_PAGE_SIZE && last ? String(last.id) : null,
  };
}

/** Adds a comment to an issue. It records activity but leaves the issue itself unchanged. */
export function addComment(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: AddCommentInput,
  now = new Date(),
): Comment {
  checkActor(actor);
  const parsed = parse(AddCommentSchema, input, HINT);
  const at = now.toISOString();
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    const row = db
      .insert(comments)
      .values({
        issueId: issue.id,
        body: parsed.body,
        actorKind: actor.kind,
        actorId: actor.id,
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
    return toComment(issue, row);
  });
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
  checkActor(actor);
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
    if (row.body === parsed.body) return toComment(issue, row);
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
    return toComment(issue, updated);
  });
}
