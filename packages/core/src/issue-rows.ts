import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issueLinks, issues, runs } from "./db/schema.ts";
import { AshlogError, validationFailed } from "./errors.ts";
import { ISSUE_PAGE_SIZE } from "./issue-list.ts";
import { getIssue, ISSUE_KEY, IssueSchema, issueFields, parse, withKeys } from "./issues.ts";

const PAGE_MAX = 100;
const QUERY_MAX = 200;

/** The epic an issue sits under (itself for an epic), named in its group's heading. */
export const RowEpicSchema = z.object({ key: z.string(), title: z.string() });

/** What one row of a board's List view shows (docs/ui/issue-list.md decision 1). */
export const IssueRowSchema = IssueSchema.pick({
  key: true,
  type: true,
  title: true,
  status: true,
  statusCategory: true,
  rank: true,
  parentKey: true,
  blocked: true,
  claim: true,
}).extend({
  /** The keys of the open issues it is blocked by, by key; empty unless it is Blocked. */
  blockedBy: z.array(z.string()),
  /** The epic it sits under, itself for an epic; null in the No epic group. */
  epic: RowEpicSchema.nullable(),
  /** The harness of the agent run that holds it; null unless an agent does. */
  claimHarness: z.string().nullable(),
});
export type IssueRow = z.infer<typeof IssueRowSchema>;

export const ListIssueRowsSchema = z.object({
  /** An issue key (an old one too), or text to find in titles; a matching epic brings its group. */
  q: z.string().trim().max(QUERY_MAX).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(ISSUE_PAGE_SIZE),
  cursor: z.string().optional(),
});
export type ListIssueRowsInput = z.input<typeof ListIssueRowsSchema>;

export interface IssueRowPage {
  rows: IssueRow[];
  nextCursor: string | null;
}

// An epic is always top level and a sub-issue is the third level (ADR 0002), so
// an issue's root is at most two hops up; the root is its epic when it is one.
const rootId = sql`coalesce((select p.parent_id from issues p where p.id = ${issues.parentId}),
  ${issues.parentId}, ${issues.id})`;
const epicIdSql = sql`(select e.id from issues e where e.id = ${rootId} and e.type = 'epic')`;
const epicId = sql<number | null>`${epicIdSql}`.mapWith((v) => (v === null ? null : Number(v)));

// Rows sort by group (epics by rank, then No epic last), the epic itself first
// in its group, then rank (highest first) and id. Each key is [expression, asc?].
const SORT: [SQL, boolean][] = [
  [sql`(${epicIdSql} is null)`, true],
  [sql`coalesce((select e.rank from issues e where e.id = ${epicIdSql}), '')`, false],
  [sql`coalesce(${epicIdSql}, 0)`, true],
  [sql`(${issues.type} <> 'epic')`, true],
  [sql`${issues.rank}`, false],
  [sql`${issues.id}`, true],
];
type SortKey = [number, string, number, number, string, number];
const SORT_TYPES = ["number", "string", "number", "number", "string", "number"];

const encodeCursor = (key: SortKey) => Buffer.from(JSON.stringify(key)).toString("base64url");

function decodeCursor(cursor: string): SortKey {
  try {
    const key = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      Array.isArray(key) &&
      key.length === SORT.length &&
      key.every((v, i) => typeof v === SORT_TYPES[i])
    ) {
      return key as SortKey;
    }
  } catch {}
  throw validationFailed(
    `"${cursor}" is not an issue row cursor.`,
    "Pass back the nextCursor of the previous page, with the same q, or leave it out for the first page.",
  );
}

/** Rows strictly after the cursor's sort key, in SORT order. */
function after(key: SortKey): SQL {
  const ors = SORT.map(([expr, asc], i) => {
    const equal = SORT.slice(0, i).map(([e], j) => sql`${e} = ${key[j]}`);
    const past = asc ? sql`${expr} > ${key[i]}` : sql`${expr} < ${key[i]}`;
    return sql.join([...equal, past], sql` and `);
  });
  return sql`(${sql.join(
    ors.map((o) => sql`(${o})`),
    sql` or `,
  )})`;
}

/** The issue a key or old key names, if the text is one and it is on this board. */
function keyMatch(db: Database, text: string, boardKey: string): number | undefined {
  if (!ISSUE_KEY.test(text)) return undefined;
  try {
    const issue = getIssue(db, text);
    return issue.boardKey === boardKey ? issue.id : undefined;
  } catch (err) {
    if (err instanceof AshlogError && err.code === "not_found") return undefined;
    throw err;
  }
}

/** The keys of each issue's open blockers (outside Done and Canceled), keyed by issue id. */
export function openBlockers(db: Database, ids: number[]): Map<number, string[]> {
  const byIssue = new Map<number, string[]>();
  if (!ids.length) return byIssue;
  const rows = db
    .select({ issueId: issueLinks.issueId, boardKey: boards.key, number: issues.number })
    .from(issueLinks)
    .innerJoin(issues, eq(issues.id, issueLinks.blockerId))
    .innerJoin(boards, eq(boards.id, issues.boardId))
    .innerJoin(columns, eq(columns.id, issues.columnId))
    .where(
      and(inArray(issueLinks.issueId, ids), sql`${columns.category} not in ('done', 'canceled')`),
    )
    .orderBy(boards.key, issues.number)
    .all();
  for (const r of rows) {
    byIssue.set(r.issueId, [...(byIssue.get(r.issueId) ?? []), `${r.boardKey}-${r.number}`]);
  }
  return byIssue;
}

/**
 * A board's List view, a page at a time: issues grouped by epic (epics by rank,
 * each epic first in its own group, No epic last) and by rank inside each group.
 * Each row carries what the list shows, so one call fills a page. Archived
 * issues stay hidden; `q` narrows to an issue key or to text in titles.
 */
export function listIssueRows(
  db: Database,
  boardKey: string,
  input: ListIssueRowsInput = {},
): IssueRowPage {
  const board = getBoardRow(db, boardKey);
  const query = parse(
    ListIssueRowsSchema,
    input,
    `q is an issue key or title text of at most ${QUERY_MAX} characters; limit is 1-${PAGE_MAX}.`,
  );
  if (board.archivedAt !== null) return { rows: [], nextCursor: null };
  const where: SQL[] = [eq(issues.boardId, board.id), isNull(issues.archivedAt)];
  if (query.q) {
    const id = keyMatch(db, query.q, board.key);
    const q = query.q.toLowerCase();
    const matches = (title: SQL, issueId: SQL) =>
      id === undefined
        ? sql`instr(lower(${title}), ${q}) > 0`
        : sql`(instr(lower(${title}), ${q}) > 0 or ${issueId} = ${id})`;
    // An epic that matches brings its whole group, so its children show under it.
    where.push(
      sql`(${matches(sql`${issues.title}`, sql`${issues.id}`)} or exists (select 1 from issues e
        where e.id = ${epicIdSql} and ${matches(sql`e.title`, sql`e.id`)}))`,
    );
  }
  if (query.cursor !== undefined) where.push(after(decodeCursor(query.cursor)));
  // node:sqlite hands computed integers back as bigints; cursors are JSON.
  const sortFields = Object.fromEntries(
    SORT.map(([expr], i) => [
      `s${i}`,
      SORT_TYPES[i] === "number" ? sql`${expr}`.mapWith(Number) : sql`${expr}`.mapWith(String),
    ]),
  );
  const found = db
    .select({ ...issueFields, ...sortFields, epicId })
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(and(...where))
    .orderBy(...SORT.map(([expr, asc]) => (asc ? sql`${expr} asc` : sql`${expr} desc`)))
    .limit(query.limit + 1)
    .all() as (Parameters<typeof withKeys>[1][number] & Record<string, unknown>)[];
  const kept = found.slice(0, query.limit);
  const last = kept.at(-1);
  const full = withKeys(db, kept);
  const blockers = openBlockers(
    db,
    full.filter((i) => i.blocked).map((i) => i.id),
  );
  const epicIds = [...new Set(kept.map((r) => r.epicId as number | null))].filter(
    (id): id is number => id !== null,
  );
  const epics = new Map(
    epicIds.length
      ? db
          .select({ id: issues.id, number: issues.number, title: issues.title })
          .from(issues)
          .where(inArray(issues.id, epicIds))
          .all()
          .map((e) => [e.id, { key: `${board.key}-${e.number}`, title: e.title }])
      : [],
  );
  const runIds = full.flatMap((i) => (i.claim?.runId == null ? [] : [i.claim.runId]));
  const harnesses = new Map(
    runIds.length
      ? db
          .select({ id: runs.id, harness: runs.harness })
          .from(runs)
          .where(inArray(runs.id, runIds))
          .all()
          .map((r) => [r.id, r.harness])
      : [],
  );
  const rows = full.map((issue, i) => {
    const id = kept[i]?.epicId as number | null;
    return IssueRowSchema.parse({
      ...issue,
      blockedBy: blockers.get(issue.id) ?? [],
      epic: id === null ? null : (epics.get(id) ?? null),
      claimHarness: issue.claim?.runId == null ? null : (harnesses.get(issue.claim.runId) ?? null),
    });
  });
  return {
    rows,
    nextCursor:
      found.length > query.limit && last
        ? encodeCursor(SORT.map((_, i) => last[`s${i}`]) as SortKey)
        : null,
  };
}
