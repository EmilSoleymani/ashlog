import { eq, sql } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { boards } from "./db/schema.ts";
import { notFound } from "./errors.ts";

export type BoardRow = typeof boards.$inferSelect;

/** Finds a board's own row by its key, ignoring case. */
export function findBoardRow(db: Database, key: string): BoardRow | undefined {
  return db
    .select()
    .from(boards)
    .where(eq(sql`lower(${boards.key})`, key.toLowerCase()))
    .get();
}

export function getBoardRow(db: Database, key: string): BoardRow {
  const board = findBoardRow(db, key);
  if (!board) throw notFound(`Board ${key} not found.`, "List boards with GET /boards.");
  return board;
}
