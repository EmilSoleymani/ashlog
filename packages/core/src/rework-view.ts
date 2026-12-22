import { and, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db/index.ts";
import { boards, columns, issues } from "./db/schema.ts";
import { validationFailed } from "./errors.ts";
import { IssueSchema, issueFields, parse, withKeys } from "./issues.ts";
import { ReworkReviewSchema, reworkReviews } from "./pull-request-rows.ts";

// The Needs rework view (CONTEXT.md: Needs rework; ADR 0007 consequences):
// every issue that needs rework, across boards, with the reviews that say so.

/** The view holds this many issues a page. */
export const REWORK_PAGE_SIZE = 25;

export const ReworkQuerySchema = z.object({ cursor: z.string().optional() });
export type ReworkQuery = z.input<typeof ReworkQuerySchema>;

export const ReworkItemSchema = IssueSchema.pick({
  key: true,
  boardKey: true,
  type: true,
  title: true,
  status: true,
  statusCategory: true,
  readiness: true,
  claim: true,
  linkedPullRequests: true,
}).extend({
  /** The changes-requested reviews since its last done hand-back, oldest first. */
  reviews: z.array(ReworkReviewSchema),
});
export type ReworkItem = z.infer<typeof ReworkItemSchema>;

export const ReworkPageSchema = z.object({
  issues: z.array(ReworkItemSchema),
  /** Every issue that needs rework, across all pages. */
  total: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type ReworkPage = z.infer<typeof ReworkPageSchema>;

// A cursor is the sort key of the last issue on the page.
type SortKey = [rank: string, id: number];

const encodeCursor = (key: SortKey) => Buffer.from(JSON.stringify(key)).toString("base64url");

function decodeCursor(cursor: string): SortKey {
  try {
    const key = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      Array.isArray(key) &&
      key.length === 2 &&
      typeof key[0] === "string" &&
      Number.isInteger(key[1])
    ) {
      return key as SortKey;
    }
  } catch {}
  throw validationFailed(
    `"${cursor}" is not a needs rework cursor.`,
    "Pass back the nextCursor of the previous page, or leave it out for the first page.",
  );
}

/**
 * Lists the issues that need rework on every board, highest rank first as claim
 * next hands them out, 25 a page, with the total for a badge. One that is being
 * reworked stays listed, with its claim, until it is handed back done. Archived
 * issues and archived boards' issues are left out, as in issue lists.
 */
export function reworkIssues(db: Database, input: ReworkQuery = {}): ReworkPage {
  const query = parse(ReworkQuerySchema, input, "cursor is a previous page's nextCursor.");
  const where: SQL[] = [
    sql`${issueFields.needsRework} = 1`,
    isNull(issues.archivedAt),
    isNull(boards.archivedAt),
  ];
  const { total } = db
    .select({ total: sql<number>`count(*)`.mapWith(Number) })
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .where(and(...where))
    .get() ?? { total: 0 };
  if (query.cursor !== undefined) {
    const [rank, id] = decodeCursor(query.cursor);
    where.push(
      sql`(${issues.rank} < ${rank} or (${issues.rank} = ${rank} and ${issues.id} > ${id}))`,
    );
  }
  const rows = db
    .select({ ...issueFields, doneHandedBackAt: issues.doneHandedBackAt })
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(and(...where))
    .orderBy(desc(issues.rank), issues.id)
    .limit(REWORK_PAGE_SIZE + 1)
    .all();
  const kept = rows.slice(0, REWORK_PAGE_SIZE);
  const last = kept.at(-1);
  return {
    issues: withKeys(db, kept).map((issue, i) =>
      ReworkItemSchema.parse({
        ...issue,
        reviews: reworkReviews(db, issue.id, kept[i]?.doneHandedBackAt ?? null),
      }),
    ),
    total,
    nextCursor: rows.length > REWORK_PAGE_SIZE && last ? encodeCursor([last.rank, last.id]) : null,
  };
}
