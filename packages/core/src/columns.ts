import { and, asc, count, eq, gt, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { createSelectSchema } from "drizzle-orm/zod";
import { z } from "zod";
import { created, diff, recordActivity } from "./activity.ts";
import type { Actor } from "./actors.ts";
import { type BoardRow, getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { columns, issues, STATUS_CATEGORIES } from "./db/schema.ts";
import { AshlogError, notFound, validationFailed } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";

export { STATUS_CATEGORIES };
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

/** Every board keeps at least one column of each of these (CONTEXT.md: Column). */
const REQUIRED_CATEGORIES: readonly StatusCategory[] = ["todo", "done"];

const DEFAULT_NAMES: Record<StatusCategory, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  canceled: "Canceled",
};

const NAME_MAX = 100;
const columnName = z.string().trim().min(1).max(NAME_MAX);
const position = z.number().int().min(0);

export const ColumnSchema = createSelectSchema(columns).omit({ boardId: true });
export type Column = z.infer<typeof ColumnSchema>;

export const AddColumnSchema = z.object({
  name: columnName,
  category: z.enum(STATUS_CATEGORIES),
  position: position.optional(),
});
export type AddColumnInput = z.input<typeof AddColumnSchema>;

export const UpdateColumnSchema = z.object({
  name: columnName.optional(),
  position: position.optional(),
});
export type UpdateColumnInput = z.input<typeof UpdateColumnSchema>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  throw validationFailed(
    `Invalid column${where}: ${issue?.message ?? "validation failed"}.`,
    `Column names are 1-${NAME_MAX} characters; categories are ${STATUS_CATEGORIES.join(", ")}.`,
  );
}

function checkPosition(value: number, max: number): void {
  if (value > max) {
    throw validationFailed(
      `Position ${value} is past the end of the board.`,
      `Use a position from 0 to ${max}.`,
    );
  }
}

const columnFields = {
  id: columns.id,
  name: columns.name,
  category: columns.category,
  position: columns.position,
  createdAt: columns.createdAt,
  updatedAt: columns.updatedAt,
};

/** Gives a new board one column per status category, in their fixed order. */
export function addDefaultColumns(db: Database, boardId: number, at: string): void {
  db.insert(columns)
    .values(
      STATUS_CATEGORIES.map((category, i) => ({
        boardId,
        name: DEFAULT_NAMES[category],
        category,
        position: i,
        createdAt: at,
        updatedAt: at,
      })),
    )
    .run();
}

/** The columns of each board, left to right, keyed by board id. */
export function columnsByBoard(db: Database, boardIds: number[]): Map<number, Column[]> {
  const rows = db
    .select({ boardId: columns.boardId, ...columnFields })
    .from(columns)
    .where(inArray(columns.boardId, boardIds))
    .orderBy(asc(columns.boardId), asc(columns.position))
    .all();
  const byBoard = new Map<number, Column[]>(boardIds.map((id) => [id, []]));
  for (const { boardId, ...column } of rows) byBoard.get(boardId)?.push(column);
  return byBoard;
}

export function listColumns(db: Database, boardKey: string): Column[] {
  const board = getBoardRow(db, boardKey);
  return columnsByBoard(db, [board.id]).get(board.id) ?? [];
}

/** The id of a board's leftmost column of a status category. */
export function firstColumnId(db: Database, boardKey: string, category: StatusCategory): number {
  const column = listColumns(db, boardKey).find((c) => c.category === category);
  if (!column) {
    throw notFound(
      `Board ${boardKey} has no ${DEFAULT_NAMES[category]} column.`,
      `List its columns with GET /boards/${boardKey}/columns.`,
    );
  }
  return column.id;
}

function getColumn(db: Database, board: BoardRow, columnId: number): Column {
  const column = db
    .select(columnFields)
    .from(columns)
    .where(and(eq(columns.id, columnId), eq(columns.boardId, board.id)))
    .get();
  if (!column) {
    throw notFound(
      `Board ${board.key} has no column ${columnId}.`,
      `List its columns with GET /boards/${board.key}/columns.`,
    );
  }
  return column;
}

function columnCount(db: Database, boardId: number): number {
  return db.select({ n: count() }).from(columns).where(eq(columns.boardId, boardId)).get()?.n ?? 0;
}

/** Shifts the positions in [from, to] of a board's columns by `by`. */
function shift(db: Database, boardId: number, from: number, to: number, by: 1 | -1): void {
  db.update(columns)
    .set({ position: sql`${columns.position} + ${by}` })
    .where(
      and(eq(columns.boardId, boardId), gte(columns.position, from), lte(columns.position, to)),
    )
    .run();
}

// node:sqlite is synchronous on one connection, so calls on `db` inside a
// `db.transaction` callback run within that transaction.

/** Adds a column at `position` (default: the right end), shifting later ones right. */
export function addColumn(
  db: Database,
  actor: Actor,
  boardKey: string,
  input: AddColumnInput,
  now = new Date(),
): Column {
  checkWrite(db, actor, { kind: "other", what: "add a column" });
  const board = getBoardRow(db, boardKey);
  const { name, category, position: wanted } = parse(AddColumnSchema, input);
  const at = now.toISOString();
  return db.transaction(() => {
    const end = columnCount(db, board.id);
    const position = wanted ?? end;
    checkPosition(position, end);
    shift(db, board.id, position, end, 1);
    const column = db
      .insert(columns)
      .values({ boardId: board.id, name, category, position, createdAt: at, updatedAt: at })
      .returning(columnFields)
      .get();
    recordActivity(db, actor, {
      boardId: board.id,
      columnId: column.id,
      action: "column.added",
      changes: created(column, ["name", "category", "position"]),
      at,
    });
    return column;
  });
}

/** Renames a column and/or moves it to another position. */
export function updateColumn(
  db: Database,
  actor: Actor,
  boardKey: string,
  columnId: number,
  input: UpdateColumnInput,
  now = new Date(),
): Column {
  checkWrite(db, actor, { kind: "other", what: "change a column" });
  const board = getBoardRow(db, boardKey);
  const changes = parse(UpdateColumnSchema, input);
  return db.transaction(() => {
    const column = getColumn(db, board, columnId);
    const to = changes.position ?? column.position;
    checkPosition(to, columnCount(db, board.id) - 1);
    const name = changes.name ?? column.name;
    if (to === column.position && name === column.name) return column;
    if (to < column.position) shift(db, board.id, to, column.position - 1, 1);
    if (to > column.position) shift(db, board.id, column.position + 1, to, -1);
    const updatedAt = now.toISOString();
    db.update(columns)
      .set({ name, position: to, updatedAt })
      .where(eq(columns.id, column.id))
      .run();
    const updated = { ...column, name, position: to, updatedAt };
    recordActivity(db, actor, {
      boardId: board.id,
      columnId: column.id,
      action: "column.updated",
      changes: diff(column, updated, ["name", "position"]),
      at: updatedAt,
    });
    return updated;
  });
}

/** Removes an empty column, as long as the board keeps a Todo and a Done column. */
export function removeColumn(
  db: Database,
  actor: Actor,
  boardKey: string,
  columnId: number,
  now = new Date(),
): void {
  checkWrite(db, actor, { kind: "other", what: "remove a column" });
  const board = getBoardRow(db, boardKey);
  db.transaction(() => {
    const column = getColumn(db, board, columnId);
    if (REQUIRED_CATEGORIES.includes(column.category)) {
      const others = db
        .select({ n: count() })
        .from(columns)
        .where(
          and(
            eq(columns.boardId, board.id),
            eq(columns.category, column.category),
            ne(columns.id, column.id),
          ),
        )
        .get();
      if (!others?.n) {
        throw new AshlogError(
          "column_category_required",
          `Column "${column.name}" is board ${board.key}'s only ${DEFAULT_NAMES[column.category]} column.`,
          "Every board needs at least one Todo and one Done column. Add another first.",
        );
      }
    }
    const held = db.select({ n: count() }).from(issues).where(eq(issues.columnId, column.id)).get();
    if (held?.n) {
      throw new AshlogError(
        "column_not_empty",
        `Column "${column.name}" still holds ${held.n} issue${held.n === 1 ? "" : "s"}.`,
        "Move its issues to another column first.",
      );
    }
    db.delete(columns).where(eq(columns.id, column.id)).run();
    db.update(columns)
      .set({ position: sql`${columns.position} - 1` })
      .where(and(eq(columns.boardId, board.id), gt(columns.position, column.position)))
      .run();
    recordActivity(db, actor, {
      boardId: board.id,
      columnId: column.id,
      action: "column.removed",
      changes: {
        name: { from: column.name, to: null },
        category: { from: column.category, to: null },
      },
      at: now.toISOString(),
    });
  });
}
