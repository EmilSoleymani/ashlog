import { asc, eq, isNull } from "drizzle-orm";
import { createInsertSchema, createSelectSchema } from "drizzle-orm/zod";
import { z } from "zod";
import { created, diff, recordActivity } from "./activity.ts";
import { type Actor, DEFAULT_OWNER_ID } from "./actors.ts";
import { BOARD_KEY_HINT, BOARD_KEY_PATTERN } from "./board-key.ts";
import { type BoardRow, findBoardRow, getBoardRow } from "./board-rows.ts";
import { addDefaultColumns, ColumnSchema, columnsByBoard } from "./columns.ts";
import type { Database } from "./db/index.ts";
import { boards, MODEL_TIERS } from "./db/schema.ts";
import { AshlogError, validationFailed } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";

export { BOARD_KEY_PATTERN, DEFAULT_OWNER_ID };

const NAME_MAX = 100;

/** Stale and dead times run from 1 minute to 30 days. */
export const EXPIRY_MAX_MINUTES = 30 * 24 * 60;
const minutes = z.number().int().min(1).max(EXPIRY_MAX_MINUTES);

/** A board with its columns, left to right. */
export const BoardSchema = createSelectSchema(boards)
  .omit({ nextIssueNumber: true })
  .extend({ columns: z.array(ColumnSchema) });
export type Board = z.infer<typeof BoardSchema>;

const boardName = z.string().trim().min(1).max(NAME_MAX);

export const CreateBoardSchema = createInsertSchema(boards, {
  key: z.string(),
  name: boardName,
}).pick({ key: true, name: true });
export type CreateBoardInput = z.infer<typeof CreateBoardSchema>;

export const UpdateBoardSchema = createInsertSchema(boards, {
  key: z.string(),
  name: boardName,
  staleAfterMinutes: minutes,
  deadAfterMinutes: minutes,
})
  .pick({
    key: true,
    name: true,
    defaultModelTier: true,
    allowPrivateDestinations: true,
    staleAfterMinutes: true,
    deadAfterMinutes: true,
    doneOnMerge: true,
  })
  .partial();
export type UpdateBoardInput = z.infer<typeof UpdateBoardSchema>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  throw validationFailed(
    `Invalid board${where}: ${issue?.message ?? "validation failed"}.`,
    `Board names are 1-${NAME_MAX} characters; default model tiers are ${MODEL_TIERS.join(", ")}; ` +
      `stale and dead times are whole minutes from 1 to ${EXPIRY_MAX_MINUTES}.`,
  );
}

function checkKey(key: string): void {
  if (!BOARD_KEY_PATTERN.test(key)) {
    throw new AshlogError(
      "board_key_invalid",
      `"${key}" is not a valid board key.`,
      BOARD_KEY_HINT,
    );
  }
}

/** Only a person sets stale and dead times, and dead stays the longer one. */
function checkExpiry(
  actor: Actor,
  changes: UpdateBoardInput,
  next: { staleAfterMinutes: number; deadAfterMinutes: number },
): void {
  if (changes.staleAfterMinutes === undefined && changes.deadAfterMinutes === undefined) return;
  if (actor.kind !== "person") {
    throw new AshlogError(
      "person_only",
      "Only a person can set a board's stale and dead times.",
      "Use a person token.",
    );
  }
  if (next.deadAfterMinutes <= next.staleAfterMinutes) {
    throw validationFailed(
      `Dead after ${next.deadAfterMinutes} minutes must be longer than stale after ${next.staleAfterMinutes}.`,
      "Set deadAfterMinutes above staleAfterMinutes; send both to change them together.",
    );
  }
}

function withColumns(db: Database, rows: BoardRow[]): Board[] {
  const byBoard = columnsByBoard(
    db,
    rows.map((b) => b.id),
  );
  return rows.map(({ nextIssueNumber: _, ...b }) => ({ ...b, columns: byBoard.get(b.id) ?? [] }));
}

function withColumnsOne(db: Database, row: BoardRow): Board {
  return withColumns(db, [row])[0] as Board;
}

export function createBoard(
  db: Database,
  actor: Actor,
  input: CreateBoardInput,
  now = new Date(),
): Board {
  checkWrite(db, actor, { kind: "other", what: "create a board" });
  const { key, name } = parse(CreateBoardSchema, input);
  checkKey(key);
  if (findBoardRow(db, key)) {
    throw new AshlogError(
      "board_key_taken",
      `Board key ${key} is already taken.`,
      "Choose another key; keys are unique across boards, ignoring case.",
    );
  }
  const at = now.toISOString();
  const row = db.transaction(() => {
    const inserted = db
      .insert(boards)
      .values({ key, name, ownerId: DEFAULT_OWNER_ID, createdAt: at, updatedAt: at })
      .returning()
      .get();
    recordActivity(db, actor, {
      boardId: inserted.id,
      action: "board.created",
      changes: created({ key, name }, ["key", "name"]),
      at,
    });
    // The default columns come with the board, so board.created covers them.
    addDefaultColumns(db, inserted.id, at);
    return inserted;
  });
  return withColumnsOne(db, row);
}

/** Every board, oldest first; archived boards only with `includeArchived`. */
export function listBoards(db: Database, { includeArchived = false } = {}): Board[] {
  const rows = db
    .select()
    .from(boards)
    .where(includeArchived ? undefined : isNull(boards.archivedAt))
    .orderBy(asc(boards.id))
    .all();
  return withColumns(db, rows);
}

/** Finds a board by its key, ignoring case. */
export function getBoard(db: Database, key: string): Board {
  return withColumnsOne(db, getBoardRow(db, key));
}

/**
 * Renames a board, sets its default model tier, lets its notification
 * channels reach private addresses, turns done on merge on or off, or sets how
 * long its runs may stay quiet before they are stale or dead (only a person,
 * and dead longer than stale).
 * Its key cannot change in v1, because issue keys carry it.
 */
export function updateBoard(
  db: Database,
  actor: Actor,
  key: string,
  input: UpdateBoardInput,
  now = new Date(),
): Board {
  const board = getBoard(db, key);
  const changes = parse(UpdateBoardSchema, input);
  if (changes.key !== undefined && changes.key !== board.key) {
    throw new AshlogError(
      "board_key_immutable",
      `Board ${board.key} cannot change its key.`,
      "Board keys are fixed at creation because issue keys carry them. Change the name instead.",
    );
  }
  const next = {
    name: changes.name ?? board.name,
    defaultModelTier: changes.defaultModelTier ?? board.defaultModelTier,
    allowPrivateDestinations: changes.allowPrivateDestinations ?? board.allowPrivateDestinations,
    staleAfterMinutes: changes.staleAfterMinutes ?? board.staleAfterMinutes,
    deadAfterMinutes: changes.deadAfterMinutes ?? board.deadAfterMinutes,
    doneOnMerge: changes.doneOnMerge ?? board.doneOnMerge,
  };
  // Before the held-issue check, so an agent setting stale or dead times hears
  // the more specific person_only.
  checkExpiry(actor, changes, next);
  checkWrite(db, actor, { kind: "other", what: "change a board" });
  const changed = diff(board, { ...board, ...next }, [
    "name",
    "defaultModelTier",
    "allowPrivateDestinations",
    "staleAfterMinutes",
    "deadAfterMinutes",
    "doneOnMerge",
  ]);
  if (Object.keys(changed).length === 0) return board;
  const updatedAt = now.toISOString();
  const updated = { ...board, ...next, updatedAt };
  db.transaction(() => {
    db.update(boards)
      .set({ ...next, updatedAt })
      .where(eq(boards.id, board.id))
      .run();
    recordActivity(db, actor, {
      boardId: board.id,
      action: "board.updated",
      changes: changed,
      at: updatedAt,
    });
  });
  return updated;
}
