import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { created, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { type BoardRow, getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issueKeyAliases, issueLabels, issues, labels } from "./db/schema.ts";
import { AshlogError, conflict, hierarchyInvalid } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { edgeRank, getIssue, type Issue, parse } from "./issues.ts";
import { findLabel } from "./labels.ts";

export const MoveToBoardSchema = z.object({
  /** The key of the board to move the issue to. */
  board: z.string().trim().min(1),
  if_version: z.number().int().min(1).optional(),
});
export type MoveToBoardInput = z.input<typeof MoveToBoardSchema>;

/** The issue and everything under it, parents before children, each level in key order. */
function withDescendants(db: Database, root: Issue): number[] {
  const ids = [root.id];
  for (let level = [root.id]; level.length > 0; ) {
    level = db
      .select({ id: issues.id })
      .from(issues)
      .where(inArray(issues.parentId, level))
      .orderBy(asc(issues.number))
      .all()
      .map((r) => r.id);
    ids.push(...level);
  }
  return ids;
}

/** The target board's first column (left to right) in a status category. */
function columnFor(db: Database, board: BoardRow, issue: Issue): number {
  const column = db
    .select({ id: columns.id })
    .from(columns)
    .where(and(eq(columns.boardId, board.id), eq(columns.category, issue.statusCategory)))
    .orderBy(asc(columns.position))
    .get();
  if (!column) {
    throw new AshlogError(
      "column_category_required",
      `Board ${board.key} has no column in the ${issue.statusCategory} category for ${issue.key}.`,
      `Add one with POST /boards/${board.key}/columns, or move ${issue.key} to another column first.`,
    );
  }
  return column.id;
}

/**
 * Swaps an issue's labels for the target board's labels of the same name,
 * creating any the target board lacks with the same colour.
 */
function carryLabels(db: Database, actor: Actor, issueId: number, board: BoardRow, at: string) {
  const own = db
    .select({
      id: labels.id,
      name: labels.name,
      color: labels.color,
      archivedAt: labels.archivedAt,
    })
    .from(issueLabels)
    .innerJoin(labels, eq(issueLabels.labelId, labels.id))
    .where(eq(issueLabels.issueId, issueId))
    .all();
  for (const label of own) {
    let target = findLabel(db, board.id, label.name);
    if (!target) {
      target = db
        .insert(labels)
        .values({ boardId: board.id, ...label, id: undefined, createdAt: at, updatedAt: at })
        .returning()
        .get();
      recordActivity(db, actor, {
        boardId: board.id,
        labelId: target.id,
        action: "label.created",
        changes: created(target, ["name", "color"]),
        at,
      });
    }
    db.update(issueLabels)
      .set({ labelId: target.id })
      .where(and(eq(issueLabels.issueId, issueId), eq(issueLabels.labelId, label.id)))
      .run();
  }
}

/**
 * Moves an issue and its descendants to another board (ADR 0001). Each gets the
 * target board's next number as its new key; its old key stays as an alias. Each
 * lands at the bottom of the target's first column in the same status category.
 * A child cannot move without its parent. Blocked-by links are kept.
 */
export function moveToBoard(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: MoveToBoardInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const hint = "Send { board: key } with the key of the board to move the issue to.";
  const { board: boardKey, if_version: ifVersion } = parse(MoveToBoardSchema, input, hint);
  return db.transaction(() => {
    const root = getIssue(db, ref);
    if (ifVersion !== undefined && ifVersion !== root.version) {
      throw conflict(
        `Issue ${root.key} is at version ${root.version}, not ${ifVersion}.`,
        "Someone changed it since you read it. Check `current`, then retry with its version.",
        root,
      );
    }
    checkWrite(db, actor, { kind: "issue", issue: root });
    if (root.parentKey !== null) {
      throw hierarchyInvalid(
        `${root.key} sits under ${root.parentKey}, and a parent and its children stay on one board.`,
        `Move ${root.parentKey} instead (its descendants move with it), or clear ${root.key}'s parent first.`,
      );
    }
    const from = getBoardRow(db, root.boardKey);
    const to = getBoardRow(db, boardKey);
    if (from.id === to.id) return root;
    const at = now.toISOString();
    const moving = withDescendants(db, root).map((id) => getIssue(db, id));
    const columnIds = moving.map((issue) => columnFor(db, to, issue));
    moving.forEach((issue, i) => {
      const columnId = columnIds[i] as number;
      const taken = db
        .update(boards)
        .set({ nextIssueNumber: sql`${boards.nextIssueNumber} + 1` })
        .where(eq(boards.id, to.id))
        .returning({ next: boards.nextIssueNumber })
        .get();
      const number = (taken?.next ?? 0) - 1;
      db.insert(issueKeyAliases)
        .values({ boardId: from.id, number: issue.number, issueId: issue.id })
        .run();
      db.update(issues)
        .set({
          boardId: to.id,
          number,
          columnId,
          rank: edgeRank(db, columnId, "bottom", issue.id),
          version: issue.version + 1,
          updatedAt: at,
        })
        .where(eq(issues.id, issue.id))
        .run();
      carryLabels(db, actor, issue.id, to, at);
      const changes = {
        board: { from: from.key, to: to.key },
        key: { from: issue.key, to: `${to.key}-${number}` },
        columnId: { from: issue.columnId, to: columnId },
      };
      for (const [boardId, action] of [
        [from.id, "issue.moved_out"],
        [to.id, "issue.moved_in"],
      ] as const) {
        recordActivity(db, actor, { boardId, issueId: issue.id, action, changes, at });
      }
    });
    return getIssue(db, root.id);
  });
}
