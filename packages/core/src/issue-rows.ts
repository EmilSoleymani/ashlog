import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issueLinks, issues, runs, TICKET_TYPES } from "./db/schema.ts";
import { AshlogError, validationFailed } from "./errors.ts";
import { ISSUE_PAGE_SIZE, ListIssuesSchema } from "./issue-list.ts";
import { getIssue, ISSUE_KEY, IssueSchema, issueFields, parse, withKeys } from "./issues.ts";

const PAGE_MAX = 100;
const QUERY_MAX = 200;

/** The epic an issue sits under (itself for an epic), named in its group's heading. */
export const RowEpicSchema = z.object({
  key: z.string(),
  title: z.string(),
  /** How many issues sit under the epic (sub-issues too), archived ones left out, whatever the filters. */
  issues: z.number().int(),
});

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
  needsRework: true,
  claim: true,
  linkedPullRequests: true,
}).extend({
  /** The keys of the open issues it is blocked by, by key; empty unless it is Blocked. */
  blockedBy: z.array(z.string()),
  /** The epic it sits under, itself for an epic; null in the No epic group. */
  epic: RowEpicSchema.nullable(),
  /** The harness of the agent run that holds it; null unless an agent does. */
  claimHarness: z.string().nullable(),
});
export type IssueRow = z.infer<typeof IssueRowSchema>;

/** One value or several (a query parameter repeated), always read as a list. */
const many = <T extends z.ZodType>(item: T) =>
  z.union([item, z.array(item)]).transform((v) => (Array.isArray(v) ? v : [v]) as z.output<T>[]);

export const ListIssueRowsSchema = z.object({
  /** An issue key (an old one too), or text to find in titles; a matching epic brings its group. */
  q: z.string().trim().max(QUERY_MAX).optional(),
  /** Ticket types: only issues of one of them. */
  type: many(z.enum(TICKET_TYPES)).optional(),
  /** Column ids (an issue's status): only issues in one of them. */
  status: many(z.coerce.number().int()).optional(),
  /** Epic keys (old ones too): only the groups of these epics, each epic with its issues. */
  epic: many(z.string().trim().toUpperCase().regex(ISSUE_KEY)).optional(),
  /** true: only issues that need rework; false: only issues that do not. */
  needsRework: ListIssuesSchema.shape.needsRework,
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
    "Pass back the nextCursor of the previous page, with the same q and filters, or leave it out for the first page.",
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

/** The ids of the epics on this board that the keys name; any other key matches nothing. */
function epicsNamed(db: Database, keys: string[], boardKey: string): number[] {
  return keys.flatMap((key) => {
    const id = keyMatch(db, key, boardKey);
    if (id === undefined) return [];
    const epic = db.select({ type: issues.type }).from(issues).where(eq(issues.id, id)).get();
    return epic?.type === "epic" ? [id] : [];
  });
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
    `q is an issue key or title text of at most ${QUERY_MAX} characters; type is one of ` +
      `${TICKET_TYPES.join(", ")}; status is a column id; epic is an epic's key; needsRework is true or false; limit is 1-${PAGE_MAX}.`,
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
  // Filters combine as AND; the values of one filter as OR.
  if (query.type?.length) where.push(inArray(issues.type, query.type));
  if (query.status?.length) where.push(inArray(issues.columnId, query.status));
  if (query.epic?.length) {
    const ids = epicsNamed(db, query.epic, board.key);
    if (!ids.length) return { rows: [], nextCursor: null };
    where.push(sql`${epicIdSql} in (${sql.join(ids, sql`, `)})`);
  }
  if (query.needsRework !== undefined) {
    where.push(sql`${issueFields.needsRework} = ${query.needsRework ? 1 : 0}`);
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
          .select({
            id: issues.id,
            number: issues.number,
            title: issues.title,
            // Children and grandchildren: the hierarchy stops at three levels (ADR 0002).
            // Spelled out: Drizzle leaves the table off a column in a one-table select.
            issues: sql<number>`(select count(*) from issues c where c.archived_at is null and
              (c.parent_id = "issues"."id" or c.parent_id in
                (select s.id from issues s where s.parent_id = "issues"."id")))`.mapWith(Number),
          })
          .from(issues)
          .where(inArray(issues.id, epicIds))
          .all()
          .map((e) => [e.id, { key: `${board.key}-${e.number}`, title: e.title, issues: e.issues }])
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
