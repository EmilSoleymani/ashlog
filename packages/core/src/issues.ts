import { and, asc, desc, eq, gt, inArray, lt, max, min, ne, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { created, diff, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { type BoardRow, findBoardRow, getBoardRow } from "./board-rows.ts";
import { type Database, transact } from "./db/index.ts";
import {
  ACTOR_KINDS,
  boards,
  columns,
  issueKeyAliases,
  issues,
  MODEL_TIERS,
  READINESS,
  STATUS_CATEGORIES,
  TICKET_TYPES,
} from "./db/schema.ts";
import {
  AshlogError,
  conflict,
  hierarchyInvalid,
  issueClosed,
  notFound,
  validationFailed,
} from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { IssueRepoSchema, REPOS_SOURCES, reposByIssue } from "./issue-repo-rows.ts";
import { labelNamesByIssue } from "./labels.ts";
import { checkParent } from "./parent-rules.ts";
import { linkedPullRequestsByIssue, needsRework, PullRequestSchema } from "./pull-request-rows.ts";
import { QuestionSchema, questionsByIssue } from "./question-rows.ts";
import { rankBetween } from "./rank.ts";

export { MODEL_TIERS, READINESS, TICKET_TYPES };
export type TicketType = (typeof TICKET_TYPES)[number];
export type ModelTier = (typeof MODEL_TIERS)[number];
/** Where an issue's effective model tier comes from. */
export const MODEL_TIER_SOURCES = ["set", "inherited", "board_default"] as const;
export type Readiness = (typeof READINESS)[number];

export const TITLE_MAX = 255;
const DESCRIPTION_MAX = 65_536;

const title = z.string().trim().min(1).max(TITLE_MAX);
const description = z.string().max(DESCRIPTION_MAX);
const type = z.enum(TICKET_TYPES);

/** Who holds an issue and since when (CONTEXT.md: Claim). */
export const ClaimSchema = z.object({
  kind: z.enum(ACTOR_KINDS),
  /** The person, or the agent's name. */
  id: z.string(),
  /** The agent's run that holds it; null for a person. */
  runId: z.number().int().nullable(),
  /** The run's session link; null for a person. */
  sessionLink: z.string().nullable(),
  since: z.string(),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const IssueSchema = z.object({
  id: z.number().int(),
  key: z.string(),
  boardKey: z.string(),
  number: z.number().int(),
  type,
  title: z.string(),
  description: z.string(),
  readiness: z.enum(READINESS),
  /** The effective model tier: its own, else its nearest ancestor's, else the board default. */
  modelTier: z.enum(MODEL_TIERS),
  /** set on the issue, inherited from an ancestor, or the board default. */
  modelTierSource: z.enum(MODEL_TIER_SOURCES),
  columnId: z.number().int(),
  /** The name of the column the issue sits in. */
  status: z.string(),
  statusCategory: z.enum(STATUS_CATEGORIES),
  /** Orders the issues in a column, highest first. */
  rank: z.string(),
  /** The key of the issue this one sits under, on the same board. */
  parentKey: z.string().nullable(),
  /** The names of its labels, sorted. */
  labels: z.array(z.string()),
  /** Its effective repos: its own list, else its nearest ancestor's, else the board's default repo. */
  repos: z.array(IssueRepoSchema),
  /** set on the issue, inherited from an ancestor, the board default, or none at all. */
  reposSource: z.enum(REPOS_SOURCES),
  /** Computed on every read: some issue it is blocked by is still open. */
  blocked: z.boolean(),
  /** Computed on every read: an open linked pull request got changes requested since its last done hand-back. */
  needsRework: z.boolean(),
  /** Who holds it and since when; null when nobody does. */
  claim: ClaimSchema.nullable(),
  /** The URLs of its linked pull requests, however they were linked, oldest first. */
  pullRequests: z.array(z.string()),
  /** The same pull requests as Ashlog last saw them on GitHub, each with its CI rollup. */
  linkedPullRequests: z.array(PullRequestSchema),
  /** Its questions, oldest first, open or not. While any is open, readiness is Needs info. */
  questions: z.array(QuestionSchema),
  version: z.number().int(),
  /** When it was archived; null unless it is archived. */
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Issue = z.infer<typeof IssueSchema>;

export const CreateIssueSchema = z.object({
  type,
  title,
  description: description.optional(),
  /** The parent to create it under (key or id). An agent must name its held issue or a sub-issue of its own under it. */
  parent: z.union([z.string().min(1), z.number().int()]).optional(),
  /** The column (status) it starts in, on the same board; when left out, the board's first Backlog column, or its first Todo column when it has no Backlog. */
  columnId: z.number().int().optional(),
});
export type CreateIssueInput = z.input<typeof CreateIssueSchema>;

export const UpdateIssueSchema = z.object({
  type: type.optional(),
  title: title.optional(),
  description: description.optional(),
  /** Whether and by whom the issue can be picked up; only an open issue's can change. */
  readiness: z.enum(READINESS).optional(),
  /** The issue's own model tier; null clears it so it inherits again. */
  modelTier: z.enum(MODEL_TIERS).nullable().optional(),
  if_version: z.number().int().min(1).optional(),
});
export type UpdateIssueInput = z.input<typeof UpdateIssueSchema>;

export function parse<T>(
  schema: z.ZodType<T, unknown>,
  input: unknown,
  hint = `Titles are 1-${TITLE_MAX} characters; ticket types are ${TICKET_TYPES.join(", ")}.`,
): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  throw validationFailed(
    `Invalid request${where}: ${issue?.message ?? "validation failed"}.`,
    hint,
  );
}

// Model tier (CONTEXT.md): the issue's own tier, else the nearest ancestor's
// (the hierarchy is at most three levels, so two hops), else the board default.
const parentTier = sql`(select p.model_tier from issues p where p.id = ${issues.parentId})`;
const grandparentTier = sql`(select g.model_tier from issues p
  join issues g on g.id = p.parent_id where p.id = ${issues.parentId})`;
export const effectiveModelTier = sql<ModelTier>`coalesce(${issues.modelTier}, ${parentTier},
  ${grandparentTier}, ${boards.defaultModelTier})`;
const modelTierSource = sql<(typeof MODEL_TIER_SOURCES)[number]>`case
  when ${issues.modelTier} is not null then 'set'
  when coalesce(${parentTier}, ${grandparentTier}) is not null then 'inherited'
  else 'board_default' end`;

export const issueFields = {
  id: issues.id,
  boardKey: boards.key,
  number: issues.number,
  type: issues.type,
  title: issues.title,
  description: issues.description,
  readiness: issues.readiness,
  modelTier: effectiveModelTier,
  modelTierSource,
  columnId: issues.columnId,
  status: columns.name,
  statusCategory: columns.category,
  rank: issues.rank,
  // A parent is always on the same board, so its number is enough for its key.
  parentNumber: sql<
    number | null
  >`(select p.number from ${issues} p where p.id = ${issues.parentId})`,
  // Blocked (CONTEXT.md): some blocker sits outside the Done and Canceled categories.
  blocked: sql<number>`exists (select 1 from issue_links l
    join issues b on b.id = l.blocker_id join columns c on c.id = b.column_id
    where l.issue_id = ${issues.id} and c.category not in ('done', 'canceled'))`,
  needsRework,
  claimKind: issues.claimActorKind,
  claimId: issues.claimActorId,
  claimRunId: issues.claimRunId,
  claimedAt: issues.claimedAt,
  claimSessionLink: sql<
    string | null
  >`(select r.session_link from runs r where r.id = ${issues.claimRunId})`,
  version: issues.version,
  archivedAt: issues.archivedAt,
  createdAt: issues.createdAt,
  updatedAt: issues.updatedAt,
};

type IssueRow = Omit<
  Issue,
  | "key"
  | "labels"
  | "parentKey"
  | "blocked"
  | "needsRework"
  | "claim"
  | "pullRequests"
  | "linkedPullRequests"
  | "questions"
  | "repos"
  | "reposSource"
> & {
  parentNumber: number | null;
  blocked: number | boolean;
  needsRework: number | boolean;
  claimKind: Claim["kind"] | null;
  claimId: string | null;
  claimRunId: number | null;
  claimedAt: string | null;
  claimSessionLink: string | null;
};

/** Completes issue rows with their keys, parent keys and labels. */
export function withKeys(db: Database, rows: IssueRow[]): Issue[] {
  const ids = rows.map((r) => r.id);
  const names = labelNamesByIssue(db, ids);
  const pulls = linkedPullRequestsByIssue(db, ids);
  const asked = questionsByIssue(db, ids);
  const repos = reposByIssue(db, ids);
  return rows.map(
    ({
      parentNumber,
      blocked,
      needsRework,
      claimKind,
      claimId,
      claimRunId,
      claimedAt,
      claimSessionLink,
      ...row
    }) => ({
      key: `${row.boardKey}-${row.number}`,
      ...row,
      blocked: Boolean(blocked),
      needsRework: Boolean(needsRework),
      claim:
        claimKind && claimId && claimedAt
          ? {
              kind: claimKind,
              id: claimId,
              runId: claimRunId,
              sessionLink: claimSessionLink,
              since: claimedAt,
            }
          : null,
      parentKey: parentNumber === null ? null : `${row.boardKey}-${parentNumber}`,
      labels: names.get(row.id) ?? [],
      pullRequests: (pulls.get(row.id) ?? []).map((p) => p.url),
      linkedPullRequests: pulls.get(row.id) ?? [],
      questions: asked.get(row.id) ?? [],
      repos: repos.get(row.id)?.repos ?? [],
      reposSource: repos.get(row.id)?.reposSource ?? "none",
    }),
  );
}

function selectIssue(db: Database, where: SQL | undefined): Issue | undefined {
  const row = db
    .select(issueFields)
    .from(issues)
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .innerJoin(columns, eq(issues.columnId, columns.id))
    .where(where)
    .get();
  return row && withKeys(db, [row])[0];
}

/** An issue key: a board key, a dash and a number, such as ASH-42. */
export const ISSUE_KEY = /^([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*)$/;

/** Finds an issue by its key (case-insensitive), an old key it had before a board move, or its id. */
export function getIssue(db: Database, ref: string | number): Issue {
  const text = String(ref).trim();
  let found: Issue | undefined;
  const key = ISSUE_KEY.exec(text);
  if (key) {
    const board = findBoardRow(db, key[1] as string);
    if (board) {
      const number = Number(key[2]);
      found = selectIssue(db, and(eq(issues.boardId, board.id), eq(issues.number, number)));
      const alias = found
        ? undefined
        : db
            .select({ issueId: issueKeyAliases.issueId })
            .from(issueKeyAliases)
            .where(and(eq(issueKeyAliases.boardId, board.id), eq(issueKeyAliases.number, number)))
            .get();
      if (alias) found = selectIssue(db, eq(issues.id, alias.issueId));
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

/** The rank just past the top or bottom of a column, leaving out one issue. */
export function edgeRank(
  db: Database,
  columnId: number,
  edge: "top" | "bottom",
  except = 0,
): string {
  const row = db
    .select({ rank: edge === "top" ? max(issues.rank) : min(issues.rank) })
    .from(issues)
    .where(and(eq(issues.columnId, columnId), ne(issues.id, except)))
    .get();
  const rank = row?.rank ?? null;
  return edge === "top" ? rankBetween(rank ?? "", null) : rankBetween("", rank);
}

/**
 * Creates an issue on a board. It takes the board's next number, starts at
 * readiness Needs triage, and sits at the bottom of the column it names, else the
 * board's first Backlog column, or its first Todo column when it has no Backlog.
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
  const id = db.transaction(() => {
    const parent = fields.parent === undefined ? null : getIssue(db, fields.parent);
    return insertIssue(db, actor, board, fields, parent, now.toISOString());
  });
  return getIssue(db, id);
}

/**
 * The column a new issue starts in: the one named, on this board, else the
 * leftmost Backlog column (new issues are Needs triage, and Backlog is where
 * triage happens), else the leftmost Todo column.
 */
function startColumn(db: Database, board: BoardRow, columnId: number | undefined): number {
  if (columnId !== undefined) {
    const named = db
      .select({ id: columns.id })
      .from(columns)
      .where(and(eq(columns.id, columnId), eq(columns.boardId, board.id)))
      .get();
    if (!named) {
      throw validationFailed(
        `Invalid request at columnId: board ${board.key} has no column ${columnId}.`,
        `Leave columnId out for the first Backlog column (or Todo, without one), or list the board's columns with GET /boards/${board.key}/columns.`,
      );
    }
    return named.id;
  }
  const start = firstColumn(db, board.id, "backlog") ?? firstColumn(db, board.id, "todo");
  if (start === undefined) {
    throw new AshlogError("internal", `Board ${board.key} has no Todo column.`, "Add one.");
  }
  return start;
}

/** The id of a board's leftmost column of a category, if it has one. */
export function firstColumn(
  db: Database,
  boardId: number,
  category: "backlog" | "todo",
): number | undefined {
  return db
    .select({ id: columns.id })
    .from(columns)
    .where(and(eq(columns.boardId, boardId), eq(columns.category, category)))
    .orderBy(asc(columns.position))
    .get()?.id;
}

/**
 * The body of createIssue, inside a transaction the caller opened: checks the
 * held-issue limit and the hierarchy, takes the board's next number and records
 * the activity. It goes to the bottom of its column unless `edge` says top.
 * Returns the new issue's id.
 */
export function insertIssue(
  db: Database,
  actor: Actor,
  board: BoardRow,
  fields: Pick<z.output<typeof CreateIssueSchema>, "type" | "title" | "description" | "columnId">,
  parent: Issue | null,
  at: string,
  edge: "top" | "bottom" = "bottom",
): number {
  checkWrite(db, actor, { kind: "new_issue", parent });
  const column = startColumn(db, board, fields.columnId);
  // Taking the number with one UPDATE ... RETURNING claims SQLite's write lock
  // first, so concurrent creates on any connection never share a number.
  const taken = db
    .update(boards)
    .set({ nextIssueNumber: sql`${boards.nextIssueNumber} + 1` })
    .where(eq(boards.id, board.id))
    .returning({ next: boards.nextIssueNumber })
    .get();
  if (!taken) throw new AshlogError("internal", `Board ${board.key} vanished.`, "Try again.");
  const issue = db
    .insert(issues)
    .values({
      boardId: board.id,
      columnId: column,
      number: taken.next - 1,
      type: fields.type,
      title: fields.title,
      description: fields.description ?? "",
      readiness: "needs_triage",
      rank: edgeRank(db, column, edge),
      createdRunId: actor.kind === "agent" ? (actor.runId ?? null) : null,
      createdAt: at,
      updatedAt: at,
    })
    .returning()
    .get();
  recordActivity(db, actor, {
    boardId: board.id,
    issueId: issue.id,
    action: "issue.created",
    changes: created(issue, ["type", "title", "description", "readiness", "columnId", "rank"]),
    at,
  });
  if (parent) {
    checkParent(db, getIssue(db, issue.id), parent);
    db.update(issues).set({ parentId: parent.id }).where(eq(issues.id, issue.id)).run();
    const parentAt = { boardId: board.id, at };
    recordActivity(db, actor, {
      ...parentAt,
      issueId: issue.id,
      action: "issue.parent_changed",
      changes: { parent: { from: null, to: parent.key } },
    });
    recordActivity(db, actor, {
      ...parentAt,
      issueId: parent.id,
      action: "issue.child_added",
      changes: { child: { from: null, to: `${board.key}-${issue.number}` } },
    });
  }
  return issue.id;
}

/** Closed (CONTEXT.md): the issue's column is in the Done or Canceled category. */
export const isClosed = (issue: Pick<Issue, "statusCategory">): boolean =>
  issue.statusCategory === "done" || issue.statusCategory === "canceled";

/**
 * Changes an issue's type, title, description, readiness or own model tier
 * (null clears it). Only an open issue's readiness can change. With `if_version`, the update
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
  return transact(db, () => {
    const issue = getIssue(db, ref);
    if (ifVersion !== undefined && ifVersion !== issue.version) {
      throw conflict(
        `Issue ${issue.key} is at version ${issue.version}, not ${ifVersion}.`,
        "Someone changed it since you read it. Check `current`, then retry with its version.",
        issue,
      );
    }
    const own = db
      .select({ modelTier: issues.modelTier })
      .from(issues)
      .where(eq(issues.id, issue.id))
      .get();
    const before = { ...issue, modelTier: own?.modelTier ?? null };
    const next = {
      type: changes.type ?? issue.type,
      title: changes.title ?? issue.title,
      description: changes.description ?? issue.description,
      readiness: changes.readiness ?? issue.readiness,
      modelTier: changes.modelTier === undefined ? before.modelTier : changes.modelTier,
    };
    checkWrite(db, actor, {
      kind: "issue",
      issue,
      setsReadinessOrTier:
        next.readiness !== issue.readiness || next.modelTier !== before.modelTier,
    });
    if (next.type !== issue.type) checkTypeChange(db, issue, next.type);
    if (next.readiness !== issue.readiness && isClosed(issue)) {
      throw issueClosed(
        `Issue ${issue.key} is closed (${issue.status}), so its readiness cannot change.`,
        "Move it to an open column first if it needs more work.",
      );
    }
    const open = issue.questions.filter((q) => q.state === "open").length;
    if (next.readiness !== issue.readiness && next.readiness !== "needs_info" && open > 0) {
      throw new AshlogError(
        "questions_open",
        `Issue ${issue.key} has ${open} open question${open === 1 ? "" : "s"}, so its readiness stays Needs info.`,
        `Answer or withdraw its questions first; GET /issues/${issue.key} lists them.`,
      );
    }
    const fields = ["type", "title", "description", "readiness", "modelTier"] as const;
    const changed = diff(before, { ...before, ...next }, fields);
    if (Object.keys(changed).length === 0) return issue;
    const updatedAt = now.toISOString();
    const version = issue.version + 1;
    db.update(issues)
      .set({ ...next, version, updatedAt })
      .where(eq(issues.id, issue.id))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      action: "issue.updated",
      changes: changed,
      at: updatedAt,
    });
    return getIssue(db, issue.id);
  });
}

/** Keeps the hierarchy at three levels when an issue becomes or stops being an epic. */
function checkTypeChange(db: Database, issue: Issue, type: TicketType): void {
  if (type === "epic" && issue.parentKey !== null) {
    throw hierarchyInvalid(
      `${issue.key} cannot become an epic: it sits under ${issue.parentKey}, and an epic never has a parent.`,
      `Clear its parent first with PUT /issues/${issue.key}/parent.`,
    );
  }
  if (issue.type === "epic" && type !== "epic") {
    const children = db.select({ id: issues.id }).from(issues).where(eq(issues.parentId, issue.id));
    const grandchild = db
      .select({ id: issues.id })
      .from(issues)
      .where(inArray(issues.parentId, children))
      .get();
    if (grandchild) {
      throw hierarchyInvalid(
        `${issue.key} cannot stop being an epic: its children have sub-issues, which would sit below a sub-issue.`,
        "Move those sub-issues out first; the hierarchy is at most three levels deep.",
      );
    }
  }
}

const IssueRef = z.union([z.string().min(1), z.number().int()]);

export const MoveIssueSchema = z.object({
  /** The column to move to; the issue's own column when left out. */
  columnId: z.number().int().optional(),
  /** Where in the column: top, bottom, or just above (before) or below (after) another issue. */
  position: z
    .union([
      z.enum(["top", "bottom"]),
      z.strictObject({ before: IssueRef }),
      z.strictObject({ after: IssueRef }),
    ])
    .default("top"),
  if_version: z.number().int().min(1).optional(),
});
export type MoveIssueInput = z.input<typeof MoveIssueSchema>;

/** The rank of the nearest issue above (higher) or below (lower) `rank` in a column. */
function neighbour(
  db: Database,
  columnId: number,
  rank: string,
  side: "above" | "below",
  except: number,
) {
  return (
    db
      .select({ rank: issues.rank })
      .from(issues)
      .where(
        and(
          eq(issues.columnId, columnId),
          ne(issues.id, except),
          side === "above" ? gt(issues.rank, rank) : lt(issues.rank, rank),
        ),
      )
      .orderBy(side === "above" ? asc(issues.rank) : desc(issues.rank))
      .get()?.rank ?? null
  );
}

/**
 * Moves an issue to a column (its status) and a place in that column (its rank).
 * Only the moved issue's rank changes; the rest of the column keeps theirs.
 */
export function moveIssue(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: MoveIssueInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const hint =
    'Send a columnId on the issue\'s board and a position: "top", "bottom", { "before": key } or { "after": key }.';
  const { columnId, position, if_version: ifVersion } = parse(MoveIssueSchema, input, hint);
  return transact(db, () => {
    const issue = getIssue(db, ref);
    checkWrite(db, actor, { kind: "issue", issue });
    if (ifVersion !== undefined && ifVersion !== issue.version) {
      throw conflict(
        `Issue ${issue.key} is at version ${issue.version}, not ${ifVersion}.`,
        "Someone changed it since you read it. Check `current`, then retry with its version.",
        issue,
      );
    }
    const board = getBoardRow(db, issue.boardKey);
    const target = columnId ?? issue.columnId;
    const column = db
      .select({ id: columns.id })
      .from(columns)
      .where(and(eq(columns.id, target), eq(columns.boardId, board.id)))
      .get();
    if (!column) {
      throw notFound(
        `Board ${board.key} has no column ${target}.`,
        `List its columns with GET /boards/${board.key}/columns.`,
      );
    }
    let rank: string;
    if (position === "top" || position === "bottom") {
      rank = edgeRank(db, target, position, issue.id);
    } else {
      const anchorRef = "before" in position ? position.before : position.after;
      const anchor = getIssue(db, anchorRef);
      if (anchor.id === issue.id || anchor.columnId !== target) {
        throw validationFailed(
          `Cannot place ${issue.key} next to ${anchor.key}.`,
          "Place an issue next to another issue already in the target column.",
        );
      }
      rank =
        "before" in position
          ? rankBetween(anchor.rank, neighbour(db, target, anchor.rank, "above", issue.id))
          : rankBetween(neighbour(db, target, anchor.rank, "below", issue.id) ?? "", anchor.rank);
    }
    const updatedAt = now.toISOString();
    const version = issue.version + 1;
    db.update(issues)
      .set({ columnId: target, rank, version, updatedAt })
      .where(eq(issues.id, issue.id))
      .run();
    const moved = getIssue(db, issue.id);
    recordActivity(db, actor, {
      boardId: board.id,
      issueId: issue.id,
      action: "issue.moved",
      changes: diff(issue, moved, ["columnId", "status", "rank"]),
      at: updatedAt,
    });
    return moved;
  });
}
