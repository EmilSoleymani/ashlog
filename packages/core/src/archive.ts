import { eq } from "drizzle-orm";
import { recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { type Board, getBoard } from "./boards.ts";
import type { Database } from "./db/index.ts";
import { boards, issues } from "./db/schema.ts";
import { checkWrite } from "./held-issue.ts";
import { getIssue, type Issue } from "./issues.ts";

// Archived (CONTEXT.md): hidden from normal views but kept, restorable and still
// linked. Archiving is the only way to remove an issue or a board; nothing
// deletes one. An archived issue keeps its parent, children and blocked-by
// links, and an archived blocker still counts as open until it is closed.
// Archiving or restoring something already in that state changes nothing.

function setIssueArchived(
  db: Database,
  actor: Actor,
  ref: string | number,
  archive: boolean,
  now: Date,
): Issue {
  checkActor(actor);
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    checkWrite(db, actor, { kind: "issue", issue });
    if ((issue.archivedAt !== null) === archive) return issue;
    const at = now.toISOString();
    const archivedAt = archive ? at : null;
    const version = issue.version + 1;
    db.update(issues)
      .set({ archivedAt, version, updatedAt: at })
      .where(eq(issues.id, issue.id))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      action: archive ? "issue.archived" : "issue.restored",
      changes: { archivedAt: { from: issue.archivedAt, to: archivedAt } },
      at,
    });
    return { ...issue, archivedAt, version, updatedAt: at };
  });
}

/** Archives an issue. Its children stay as they are; archive them one by one. */
export function archiveIssue(db: Database, actor: Actor, ref: string | number, now = new Date()) {
  return setIssueArchived(db, actor, ref, true, now);
}

/** Brings an archived issue back into lists. */
export function restoreIssue(db: Database, actor: Actor, ref: string | number, now = new Date()) {
  return setIssueArchived(db, actor, ref, false, now);
}

function setBoardArchived(
  db: Database,
  actor: Actor,
  key: string,
  archive: boolean,
  now: Date,
): Board {
  checkWrite(db, actor, { kind: "other", what: archive ? "archive a board" : "restore a board" });
  return db.transaction(() => {
    const board = getBoard(db, key);
    if ((board.archivedAt !== null) === archive) return board;
    const at = now.toISOString();
    const archivedAt = archive ? at : null;
    db.update(boards).set({ archivedAt, updatedAt: at }).where(eq(boards.id, board.id)).run();
    recordActivity(db, actor, {
      boardId: board.id,
      action: archive ? "board.archived" : "board.restored",
      changes: { archivedAt: { from: board.archivedAt, to: archivedAt } },
      at,
    });
    return { ...board, archivedAt, updatedAt: at };
  });
}

/**
 * Archives a board. Its issues keep their own archived state, but while the
 * board is archived they are hidden from lists; each is still found by key.
 */
export function archiveBoard(db: Database, actor: Actor, key: string, now = new Date()) {
  return setBoardArchived(db, actor, key, true, now);
}

/** Restores a board; its issues that were not archived themselves show again. */
export function restoreBoard(db: Database, actor: Actor, key: string, now = new Date()) {
  return setBoardArchived(db, actor, key, false, now);
}
