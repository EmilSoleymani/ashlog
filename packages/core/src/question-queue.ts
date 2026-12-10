import { and, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issueLinks, issues, questions } from "./db/schema.ts";
import { validationFailed } from "./errors.ts";
import { ConciseIssueSchema } from "./issue-list.ts";
import { isClosed, issueFields, parse, withKeys } from "./issues.ts";
import { type Question, QuestionSchema } from "./question-rows.ts";

// The question queue (CONTEXT.md: Question queue; ADR 0004): every open
// question across boards, the one waiting on the most work first. An issue
// waits behind a question when it is blocked by the question's issue, directly
// or further down the blocked-by chain.

/** The queue holds this many questions a page. */
export const QUESTION_PAGE_SIZE = 25;

const toList = (v: string | string[]) => (Array.isArray(v) ? v : [v]);

export const QuestionQueueQuerySchema = z.object({
  /** Board keys: only questions on these boards' issues. Every board when left out. */
  board: z
    .union([z.string(), z.array(z.string())])
    .transform(toList)
    .optional(),
  cursor: z.string().optional(),
});
export type QuestionQueueQuery = z.input<typeof QuestionQueueQuerySchema>;

export const QueuedQuestionSchema = z.object({
  question: QuestionSchema,
  /** The issue the question is on. */
  issue: ConciseIssueSchema,
  /** How many open issues wait behind that issue, directly or down the blocked-by chain. */
  waiting: z.number().int(),
});
export type QueuedQuestion = z.infer<typeof QueuedQuestionSchema>;

export const QuestionQueuePageSchema = z.object({
  questions: z.array(QueuedQuestionSchema),
  /** Every open question in the queue (on the boards asked for), across all pages. */
  total: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type QuestionQueuePage = z.infer<typeof QuestionQueuePageSchema>;

// A cursor is the sort key of the last question on the page: waiting, asked at,
// issue rank and question id.
type SortKey = [waiting: number, createdAt: string, rank: string, id: number];

const encodeCursor = (key: SortKey) => Buffer.from(JSON.stringify(key)).toString("base64url");

function decodeCursor(cursor: string): SortKey {
  try {
    const key = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      Array.isArray(key) &&
      key.length === 4 &&
      Number.isInteger(key[0]) &&
      typeof key[1] === "string" &&
      typeof key[2] === "string" &&
      Number.isInteger(key[3])
    ) {
      return key as SortKey;
    }
  } catch {}
  throw validationFailed(
    `"${cursor}" is not a question queue cursor.`,
    "Pass back the nextCursor of the previous page, or leave it out for the first page.",
  );
}

/** Most waiting first, then oldest, then highest rank, then lowest question id. */
function compare(a: SortKey, b: SortKey): number {
  if (a[0] !== b[0]) return b[0] - a[0];
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  if (a[2] !== b[2]) return a[2] > b[2] ? -1 : 1;
  return a[3] - b[3];
}

/**
 * For each issue in `from`, how many open issues wait behind it. The walk goes
 * only through open issues (not Done or Canceled, not archived, board not
 * archived): an issue that no longer blocks holds nothing up. Each issue
 * counts once however many chains reach it.
 */
export function waitingBehind(db: Database, from: number[]): Map<number, number> {
  const rows = db
    .select({
      blockerId: issueLinks.blockerId,
      issueId: issueLinks.issueId,
      statusCategory: columns.category,
      archivedAt: issues.archivedAt,
      boardArchivedAt: boards.archivedAt,
    })
    .from(issueLinks)
    .innerJoin(issues, eq(issues.id, issueLinks.issueId))
    .innerJoin(columns, eq(columns.id, issues.columnId))
    .innerJoin(boards, eq(boards.id, issues.boardId))
    .all();
  const behind = new Map<number, number[]>();
  for (const r of rows) {
    if (isClosed(r) || r.archivedAt !== null || r.boardArchivedAt !== null) continue;
    behind.set(r.blockerId, [...(behind.get(r.blockerId) ?? []), r.issueId]);
  }
  const counts = new Map<number, number>();
  for (const start of from) {
    const seen = new Set<number>([start]);
    const todo = [start];
    for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
      for (const next of behind.get(at) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        todo.push(next);
      }
    }
    counts.set(start, seen.size - 1);
  }
  return counts;
}

/**
 * Lists every open question across boards (or the boards named), the one most
 * open issues wait behind first, then the oldest, then the one on the highest
 * ranked issue, 25 a page, with the total for a badge. Questions on archived
 * issues and on archived boards' issues are left out, as in issue lists.
 */
export function questionQueue(db: Database, input: QuestionQueueQuery = {}): QuestionQueuePage {
  const query = parse(
    QuestionQueueQuerySchema,
    input,
    "board is a board key (repeat it for several); cursor is a previous page's nextCursor.",
  );
  const where: SQL[] = [
    eq(questions.state, "open"),
    isNull(issues.archivedAt),
    isNull(boards.archivedAt),
  ];
  const boardIds = query.board?.map((key) => getBoardRow(db, key.trim()).id);
  if (boardIds) where.push(inArray(issues.boardId, boardIds));
  const rows = db
    .selectDistinct(issueFields)
    .from(questions)
    .innerJoin(issues, eq(issues.id, questions.issueId))
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(and(...where))
    .all();
  const waiting = waitingBehind(
    db,
    rows.map((r) => r.id),
  );
  const queued: { key: SortKey; item: QueuedQuestion }[] = [];
  for (const issue of withKeys(db, rows)) {
    const count = waiting.get(issue.id) ?? 0;
    for (const question of issue.questions.filter((q: Question) => q.state === "open")) {
      queued.push({
        key: [count, question.createdAt, issue.rank, question.id],
        item: { question, issue: ConciseIssueSchema.parse(issue), waiting: count },
      });
    }
  }
  queued.sort((a, b) => compare(a.key, b.key));
  const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
  const rest = after ? queued.filter((q) => compare(q.key, after) > 0) : queued;
  const page = rest.slice(0, QUESTION_PAGE_SIZE);
  const last = page.at(-1);
  return {
    questions: page.map((q) => q.item),
    total: queued.length,
    nextCursor: rest.length > QUESTION_PAGE_SIZE && last ? encodeCursor(last.key) : null,
  };
}
