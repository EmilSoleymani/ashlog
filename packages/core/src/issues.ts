import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { created, diff, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { findBoardRow, getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issues, READINESS, TICKET_TYPES } from "./db/schema.ts";
import { AshlogError, conflict, notFound, validationFailed } from "./errors.ts";

export { READINESS, TICKET_TYPES };
export type TicketType = (typeof TICKET_TYPES)[number];
export type Readiness = (typeof READINESS)[number];

const TITLE_MAX = 255;
const DESCRIPTION_MAX = 65_536;

const title = z.string().trim().min(1).max(TITLE_MAX);
const description = z.string().max(DESCRIPTION_MAX);
const type = z.enum(TICKET_TYPES);

export const IssueSchema = z.object({
  id: z.number().int(),
  key: z.string(),
  boardKey: z.string(),
  number: z.number().int(),
  type,
  title: z.string(),
  description: z.string(),
  readiness: z.enum(READINESS),
  columnId: z.number().int(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Issue = z.infer<typeof IssueSchema>;

export const CreateIssueSchema = z.object({
  type,
  title,
  description: description.optional(),
});
export type CreateIssueInput = z.input<typeof CreateIssueSchema>;

export const UpdateIssueSchema = z.object({
  type: type.optional(),
  title: title.optional(),
  description: description.optional(),
  if_version: z.number().int().min(1).optional(),
});
export type UpdateIssueInput = z.input<typeof UpdateIssueSchema>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  throw validationFailed(
    `Invalid issue${where}: ${issue?.message ?? "validation failed"}.`,
    `Titles are 1-${TITLE_MAX} characters; ticket types are ${TICKET_TYPES.join(", ")}.`,
  );
}

const issueFields = {
  id: issues.id,
  boardKey: boards.key,
  number: issues.number,
  type: issues.type,
  title: issues.title,
  description: issues.description,
  readiness: issues.readiness,
  columnId: issues.columnId,
  version: issues.version,
  createdAt: issues.createdAt,
  updatedAt: issues.updatedAt,
};

type IssueRow = Omit<Issue, "key">;

const withKey = (row: IssueRow): Issue => ({ key: `${row.boardKey}-${row.number}`, ...row });

function selectIssue(db: Database, where: SQL | undefined): Issue | undefined {
  const row = db
    .select(issueFields)
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .where(where)
    .get();
  return row && withKey(row);
}

/** An issue key: a board key, a dash and a number, such as ASH-42. */
const ISSUE_KEY = /^([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*)$/;

/** Finds an issue by its key (case-insensitive) or by its id. */
export function getIssue(db: Database, ref: string | number): Issue {
  const text = String(ref).trim();
  let found: Issue | undefined;
  const key = ISSUE_KEY.exec(text);
  if (key) {
    const board = findBoardRow(db, key[1] as string);
    if (board) {
      found = selectIssue(db, and(eq(issues.boardId, board.id), eq(issues.number, Number(key[2]))));
    }
  } else if (/^[1-9][0-9]*$/.test(text)) {
    found = selectIssue(db, eq(issues.id, Number(text)));
  }
  if (!found) {
    throw notFound(
      `Issue ${text} not found.`,
      "Name an issue by its key, such as ASH-42, or by its id.",
    );
  }
  return found;
}

/**
 * Creates an issue on a board. It takes the board's next number, starts at
 * readiness Needs triage, and sits in the board's first Todo column.
 */
export function createIssue(
  db: Database,
  actor: Actor,
  boardKey: string,
  input: CreateIssueInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const board = getBoardRow(db, boardKey);
  const fields = parse(CreateIssueSchema, input);
  const at = now.toISOString();
  const id = db.transaction(() => {
    // Taking the number with one UPDATE ... RETURNING claims SQLite's write lock
    // first, so concurrent creates on any connection never share a number.
    const taken = db
      .update(boards)
      .set({ nextIssueNumber: sql`${boards.nextIssueNumber} + 1` })
      .where(eq(boards.id, board.id))
      .returning({ next: boards.nextIssueNumber })
      .get();
    const todo = db
      .select({ id: columns.id })
      .from(columns)
      .where(and(eq(columns.boardId, board.id), eq(columns.category, "todo")))
      .orderBy(asc(columns.position))
      .get();
    if (!taken || !todo) {
      throw new AshlogError("internal", `Board ${board.key} has no Todo column.`, "Add one.");
    }
    const issue = db
      .insert(issues)
      .values({
        boardId: board.id,
        columnId: todo.id,
        number: taken.next - 1,
        type: fields.type,
        title: fields.title,
        description: fields.description ?? "",
        readiness: "needs_triage",
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    recordActivity(db, actor, {
      boardId: board.id,
      issueId: issue.id,
      action: "issue.created",
      changes: created(issue, ["type", "title", "description", "readiness", "columnId"]),
      at,
    });
    return issue.id;
  });
  return getIssue(db, id);
}

/**
 * Changes an issue's type, title or description. With `if_version`, the update
 * applies only if the issue is still at that version; otherwise it fails with a
 * conflict carrying the current issue.
 */
export function updateIssue(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: UpdateIssueInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const { if_version: ifVersion, ...changes } = parse(UpdateIssueSchema, input);
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    if (ifVersion !== undefined && ifVersion !== issue.version) {
      throw conflict(
        `Issue ${issue.key} is at version ${issue.version}, not ${ifVersion}.`,
        "Someone changed it since you read it. Check `current`, then retry with its version.",
        issue,
      );
    }
    const next = {
      type: changes.type ?? issue.type,
      title: changes.title ?? issue.title,
      description: changes.description ?? issue.description,
    };
    if (
      next.type === issue.type &&
      next.title === issue.title &&
      next.description === issue.description
    ) {
      return issue;
    }
    const updatedAt = now.toISOString();
    const version = issue.version + 1;
    db.update(issues)
      .set({ ...next, version, updatedAt })
      .where(eq(issues.id, issue.id))
      .run();
    const updated = { ...issue, ...next, version, updatedAt };
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      action: "issue.updated",
      changes: diff(issue, updated, ["type", "title", "description"]),
      at: updatedAt,
    });
    return updated;
  });
}
