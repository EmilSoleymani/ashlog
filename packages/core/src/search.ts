import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issueLabels, issues, labels } from "./db/schema.ts";
import { AshlogError, validationFailed } from "./errors.ts";
import {
  ConciseIssueSchema,
  type IssuePage,
  issueFilters,
  ListIssuesSchema,
} from "./issue-list.ts";
import { getIssue, ISSUE_KEY, issueFields, parse, withKeys } from "./issues.ts";

const QUERY_MAX = 200;
const toList = (v: string | string[]) => (Array.isArray(v) ? v : [v]);

export const SearchIssuesSchema = ListIssuesSchema.extend({
  /** Words to find in titles and descriptions, or an issue key (an old one too). */
  q: z.string().trim().min(1).max(QUERY_MAX),
  /** Board keys: only issues on these boards. Every board when left out. */
  board: z
    .union([z.string(), z.array(z.string())])
    .transform(toList)
    .optional(),
});
export type SearchIssuesInput = z.input<typeof SearchIssuesSchema>;

// Title words count ten times as much as description words in the ranking.
const TITLE_WEIGHT = 10;

// A cursor is the sort key of the last issue on the page: exact key match first
// (tier 0), then relevance (bm25, lower is better), then id.
type SortKey = [tier: number, score: number, id: number];

const encodeCursor = (key: SortKey) => Buffer.from(JSON.stringify(key)).toString("base64url");

function decodeCursor(cursor: string): SortKey {
  try {
    const key = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      Array.isArray(key) &&
      key.length === 3 &&
      Number.isInteger(key[0]) &&
      typeof key[1] === "number" &&
      Number.isInteger(key[2])
    ) {
      return key as SortKey;
    }
  } catch {}
  throw validationFailed(
    `"${cursor}" is not a search cursor.`,
    "Pass back the nextCursor of the previous page, with the same q, or leave it out for the first page.",
  );
}

/**
 * Turns what a person typed into an FTS5 query: every word must appear, as a
 * word or the start of one. Quoting each word keeps FTS5 syntax out of it.
 */
export function ftsQuery(text: string): string | undefined {
  const words = text.match(/[\p{L}\p{N}]+/gu);
  return words?.map((w) => `"${w}"*`).join(" ");
}

/** The id of the issue an exact key or old key names, if the text is one. */
function exactMatch(db: Database, text: string): number | undefined {
  if (!ISSUE_KEY.test(text)) return undefined;
  try {
    return getIssue(db, text).id;
  } catch (err) {
    if (err instanceof AshlogError && err.code === "not_found") return undefined;
    throw err;
  }
}

/** Issues carrying a label of this name, on whichever board. */
const withLabelNamed = (names: string[]) =>
  inArray(
    issues.id,
    sql`(select ${issueLabels.issueId} from ${issueLabels} join ${labels} on ${labels.id} = ${issueLabels.labelId}
      where lower(${labels.name}) in (${sql.join(
        names.map((n) => sql`${n.trim().toLowerCase()}`),
        sql`, `,
      )}))`,
  );

/**
 * Searches issues across boards by words in their title and description, or
 * by issue key, with the issue list's filters and paging. An exact key or old
 * key comes first, then the best text matches.
 */
export function searchIssues(db: Database, input: SearchIssuesInput): IssuePage {
  const query = parse(
    SearchIssuesSchema,
    input,
    `q is 1-${QUERY_MAX} characters; board is a board key (repeat it for several). Other filters are as for the issue list.`,
  );
  const where: (SQL | undefined)[] = issueFilters(query);
  // Archived boards are left out like archived issues are, named or not.
  if (!query.includeArchived) where.push(isNull(boards.archivedAt));
  const boardIds = query.board?.map((key) => getBoardRow(db, key.trim()).id);
  if (boardIds) where.push(inArray(issues.boardId, boardIds));
  for (const name of query.label ?? []) {
    const known = db
      .select({ id: labels.id })
      .from(labels)
      .where(
        and(
          eq(sql`lower(${labels.name})`, name.trim().toLowerCase()),
          boardIds ? inArray(labels.boardId, boardIds) : undefined,
        ),
      )
      .get();
    if (!known) {
      throw validationFailed(
        `No board searched has a label "${name}".`,
        "Filter by label names from GET /boards/{key}/labels.",
      );
    }
  }
  if (query.label?.length) {
    if (query.labelMatch === "any") where.push(withLabelNamed(query.label));
    else for (const name of query.label) where.push(withLabelNamed([name]));
  }

  const parts: SQL[] = [];
  const match = ftsQuery(query.q);
  if (match) {
    // FTS5's rank column, set to bm25 with the column weights; bm25() itself
    // cannot be called from inside a subquery.
    parts.push(sql`select rowid as id, 1 as tier, rank as score from issue_search
      where issue_search match ${match} and rank match ${`bm25(${TITLE_WEIGHT}.0, 1.0)`}`);
  }
  const exact = exactMatch(db, query.q);
  if (exact !== undefined) parts.push(sql`select ${exact} as id, 0 as tier, 0.0 as score`);
  if (!parts.length) return { issues: [], nextCursor: null };
  const hits = sql`(select id, min(tier) as tier, min(score) as score
    from (${sql.join(parts, sql` union all `)}) group by id) hits`;

  if (query.cursor !== undefined) {
    const [tier, score, id] = decodeCursor(query.cursor);
    where.push(sql`(hits.tier > ${tier} or (hits.tier = ${tier} and hits.score > ${score})
      or (hits.tier = ${tier} and hits.score = ${score} and ${issues.id} > ${id}))`);
  }
  const rows = db
    .select({
      ...issueFields,
      tier: sql<number>`hits.tier`.mapWith(Number),
      score: sql<number>`hits.score`.mapWith(Number),
    })
    .from(issues)
    .innerJoin(hits, sql`hits.id = ${issues.id}`)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(and(...where))
    .orderBy(sql`hits.tier`, sql`hits.score`, issues.id)
    .limit(query.limit + 1)
    .all();
  const more = rows.length > query.limit;
  const kept = rows.slice(0, query.limit);
  const last = kept.at(-1);
  const page = withKeys(
    db,
    kept.map(({ tier: _t, score: _s, ...row }) => row),
  );
  return {
    issues: query.detail === "full" ? page : page.map((i) => ConciseIssueSchema.parse(i)),
    nextCursor: more && last ? encodeCursor([last.tier, last.score, last.id]) : null,
  };
}
