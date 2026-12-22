import { and, asc, desc, eq, gt, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import {
  boards,
  columns,
  issues,
  MODEL_TIERS,
  READINESS,
  STATUS_CATEGORIES,
  TICKET_TYPES,
} from "./db/schema.ts";
import { validationFailed } from "./errors.ts";
import {
  effectiveModelTier,
  type Issue,
  IssueSchema,
  issueFields,
  parse,
  withKeys,
} from "./issues.ts";
import { findLabel, issuesWithLabels } from "./labels.ts";

/** Issue lists hold this many issues a page unless asked for another size (ADR 0010). */
export const ISSUE_PAGE_SIZE = 25;
const PAGE_MAX = 100;

/** What a concise list shows of each issue; `full` shows the whole issue. */
export const ConciseIssueSchema = IssueSchema.pick({
  key: true,
  title: true,
  type: true,
  status: true,
  readiness: true,
  rank: true,
});
export type ConciseIssue = z.infer<typeof ConciseIssueSchema>;

export const ListIssuesSchema = z.object({
  /** A column id: only issues in that column. */
  status: z.coerce.number().int().optional(),
  statusCategory: z.enum(STATUS_CATEGORIES).optional(),
  type: z.enum(TICKET_TYPES).optional(),
  readiness: z.enum(READINESS).optional(),
  /** Only issues whose effective model tier is this one. */
  modelTier: z.enum(MODEL_TIERS).optional(),
  /** Label names: only issues carrying every one of them, or any one with labelMatch=any. */
  label: z
    .union([z.string(), z.array(z.string())])
    .transform((l) => (Array.isArray(l) ? l : [l]))
    .optional(),
  labelMatch: z.enum(["all", "any"]).default("all"),
  /** true: only Blocked issues; false: only issues that are not. */
  blocked: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((b) => b === "true")])
    .optional(),
  /** true: only issues that need rework; false: only issues that do not. */
  needsRework: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((b) => b === "true")])
    .optional(),
  /** true: archived issues, and the issues of an archived board, are listed too. */
  includeArchived: z
    .union([z.boolean(), z.enum(["true", "false"]).transform((b) => b === "true")])
    .default(false),
  detail: z.enum(["concise", "full"]).default("concise"),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(ISSUE_PAGE_SIZE),
  cursor: z.string().optional(),
});
export type ListIssuesInput = z.input<typeof ListIssuesSchema>;

export interface IssuePage {
  issues: (Issue | ConciseIssue)[];
  nextCursor: string | null;
}

// A cursor is the sort key of the last issue on the page: column position, rank
// and id. Paging continues after that key, so issues added meanwhile never shift
// or repeat a page.
type SortKey = [position: number, rank: string, id: number];

const encodeCursor = (key: SortKey) => Buffer.from(JSON.stringify(key)).toString("base64url");

function decodeCursor(cursor: string): SortKey {
  try {
    const key = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      Array.isArray(key) &&
      key.length === 3 &&
      Number.isInteger(key[0]) &&
      typeof key[1] === "string" &&
      Number.isInteger(key[2])
    ) {
      return key as SortKey;
    }
  } catch {}
  throw validationFailed(
    `"${cursor}" is not an issue list cursor.`,
    "Pass back the nextCursor of the previous page, or leave it out for the first page.",
  );
}

type IssueFilters = z.output<typeof ListIssuesSchema>;

/** The list filters every issue query shares, labels and paging aside. */
export function issueFilters(query: IssueFilters): SQL[] {
  const where: SQL[] = [];
  if (!query.includeArchived) where.push(isNull(issues.archivedAt));
  if (query.status !== undefined) where.push(eq(issues.columnId, query.status));
  if (query.statusCategory) where.push(eq(columns.category, query.statusCategory));
  if (query.type) where.push(eq(issues.type, query.type));
  if (query.readiness) where.push(eq(issues.readiness, query.readiness));
  if (query.modelTier) where.push(sql`${effectiveModelTier} = ${query.modelTier}`);
  if (query.blocked !== undefined) {
    where.push(sql`${issueFields.blocked} = ${query.blocked ? 1 : 0}`);
  }
  if (query.needsRework !== undefined) {
    where.push(sql`${issueFields.needsRework} = ${query.needsRework ? 1 : 0}`);
  }
  return where;
}

/**
 * Lists a board's issues, column by column left to right and highest rank first
 * within each column, a page at a time.
 */
export function listIssues(db: Database, boardKey: string, input: ListIssuesInput = {}): IssuePage {
  const board = getBoardRow(db, boardKey);
  const query = parse(
    ListIssuesSchema,
    input,
    `Filters are status (a column id), statusCategory, type, readiness, modelTier, blocked, needsRework, includeArchived (all three true or false) and label (labelMatch all or any); limit is 1-${PAGE_MAX}.`,
  );
  // An archived board's issues are hidden like archived issues are.
  if (board.archivedAt !== null && !query.includeArchived) return { issues: [], nextCursor: null };
  const where: (SQL | undefined)[] = [eq(issues.boardId, board.id), ...issueFilters(query)];
  const labelIds = (query.label ?? []).map((name) => {
    const label = findLabel(db, board.id, name.trim());
    if (!label) {
      throw validationFailed(
        `Board ${board.key} has no label "${name}".`,
        `Filter by label names from GET /boards/${board.key}/labels.`,
      );
    }
    return label.id;
  });
  if (labelIds.length && query.labelMatch === "any") {
    where.push(inArray(issues.id, issuesWithLabels(db, labelIds)));
  } else {
    for (const id of labelIds) where.push(inArray(issues.id, issuesWithLabels(db, [id])));
  }
  if (query.cursor !== undefined) {
    const [position, rank, id] = decodeCursor(query.cursor);
    where.push(
      or(
        gt(columns.position, position),
        and(eq(columns.position, position), lt(issues.rank, rank)),
        and(eq(columns.position, position), eq(issues.rank, rank), gt(issues.id, id)),
      ),
    );
  }
  const rows = db
    .select({ ...issueFields, position: columns.position })
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(and(...where))
    .orderBy(asc(columns.position), desc(issues.rank), asc(issues.id))
    .limit(query.limit + 1)
    .all();
  const more = rows.length > query.limit;
  const kept = rows.slice(0, query.limit);
  const last = kept.at(-1);
  const page = withKeys(
    db,
    kept.map(({ position: _, ...row }) => row),
  );
  return {
    issues: query.detail === "full" ? page : page.map((i) => ConciseIssueSchema.parse(i)),
    nextCursor: more && last ? encodeCursor([last.position, last.rank, last.id]) : null,
  };
}
