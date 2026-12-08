import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Key-value facts about this Ashlog instance. The first migration creates it so
// every database has a schema version from its first start.
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// A board owns its issues (ADR 0001). Its key prefixes every issue key, so it
// never changes after creation in v1.
export const boards = sqliteTable(
  "boards",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    ownerId: text("owner_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("boards_key_unique").on(sql`lower(${t.key})`)],
);

// The fixed meanings behind columns (CONTEXT.md: Status category), in default order.
export const STATUS_CATEGORIES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const;

// One stage on a board, mapped to exactly one status category. `position` is the
// column's 0-based place in the board's left-to-right flow, kept dense by the core.
export const columns = sqliteTable(
  "columns",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    name: text("name").notNull(),
    category: text("category", { enum: STATUS_CATEGORIES }).notNull(),
    position: integer("position").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("columns_board_position").on(t.boardId, t.position)],
);

// Issues arrive with their fields in a later migration; for now a row only ties an
// issue to its board and column, so a column holding issues cannot be removed.
export const issues = sqliteTable("issues", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  boardId: integer("board_id")
    .notNull()
    .references(() => boards.id),
  columnId: integer("column_id")
    .notNull()
    .references(() => columns.id),
});
