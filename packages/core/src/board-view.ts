import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getBoardRow } from "./board-rows.ts";
import { ColumnSchema, listColumns } from "./columns.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, epicNotes, issues, runs } from "./db/schema.ts";
import { UPDATE_HEALTH } from "./epic-notes.ts";
import { openBlockers } from "./issue-rows.ts";
import { type Issue, IssueSchema, isClosed, issueFields, withKeys } from "./issues.ts";
import { quietState } from "./sweeps.ts";

/** Done out of total among direct children; canceled ones count in neither. */
export const ProgressSchema = z.object({ done: z.number().int(), total: z.number().int() });

/** One card on the Board view: an epic's direct child, or a top-level issue with no epic. */
export const BoardCardSchema = IssueSchema.pick({
  key: true,
  type: true,
  title: true,
  columnId: true,
  status: true,
  statusCategory: true,
  rank: true,
  readiness: true,
  modelTier: true,
  blocked: true,
  needsRework: true,
  claim: true,
  linkedPullRequests: true,
}).extend({
  /** The keys of the open issues it is blocked by; empty unless it is Blocked. */
  blockedBy: z.array(z.string()),
  /** Its sub-issues (direct children only). */
  subIssues: ProgressSchema,
  /** How many of its questions are still open. */
  openQuestions: z.number().int(),
  /** The harness of the agent run that holds it; null unless an agent does. */
  claimHarness: z.string().nullable(),
  /** The holding agent run is quiet past its board's stale time; false for a person. */
  claimStale: z.boolean(),
});
export type BoardCard = z.infer<typeof BoardCardSchema>;

/** A swimlane's epic: its own fields and what the row header shows. */
export const BoardEpicSchema = IssueSchema.pick({
  key: true,
  title: true,
  status: true,
  statusCategory: true,
  rank: true,
}).extend({
  /** Its direct children, Done out of all but Canceled. */
  progress: ProgressSchema,
  /** How many of its open direct children are Blocked. */
  blocked: z.number().int(),
  /** The health of its latest Update; null before the first. */
  health: z.enum(UPDATE_HEALTH).nullable(),
});
export type BoardEpic = z.infer<typeof BoardEpicSchema>;

export const BoardViewSchema = z.object({
  /** The board's columns in order, each with how many cards sit in it. */
  columns: z.array(ColumnSchema.extend({ count: z.number().int() })),
  /** One row per epic by rank, highest first, then the No epic row (epic null). Cards by rank. */
  rows: z.array(z.object({ epic: BoardEpicSchema.nullable(), cards: z.array(BoardCardSchema) })),
});
export type BoardView = z.infer<typeof BoardViewSchema>;

const byRank = (a: Issue, b: Issue) => (a.rank === b.rank ? a.id - b.id : a.rank < b.rank ? 1 : -1);

/** Done out of total for a set of direct children; canceled ones count in neither. */
export function progress(children: Issue[]) {
  const counted = children.filter((c) => c.statusCategory !== "canceled");
  return { done: counted.filter((c) => c.statusCategory === "done").length, total: counted.length };
}

/** The latest Update's health per epic id. */
function latestHealth(db: Database, epicIds: number[]): Map<number, BoardEpic["health"]> {
  const health = new Map<number, BoardEpic["health"]>();
  if (!epicIds.length) return health;
  const notes = db
    .select({ issueId: epicNotes.issueId, fields: epicNotes.fields })
    .from(epicNotes)
    .where(and(inArray(epicNotes.issueId, epicIds), eq(epicNotes.kind, "update")))
    .orderBy(desc(epicNotes.id))
    .all();
  for (const note of notes) {
    if (health.has(note.issueId)) continue;
    const parsed = z.enum(UPDATE_HEALTH).safeParse(JSON.parse(note.fields).health);
    health.set(note.issueId, parsed.success ? parsed.data : null);
  }
  return health;
}

/**
 * A board's Board view (docs/ui/board.md) in one call: its columns with card
 * counts, and one row per epic by rank, then No epic. Cards are an epic's
 * direct children and top-level issues outside any epic; sub-issues are never
 * cards and every count covers direct children only. Archived issues stay out.
 */
export function getBoardView(db: Database, boardKey: string, now = new Date()): BoardView {
  const board = getBoardRow(db, boardKey);
  const found =
    board.archivedAt !== null
      ? []
      : withKeys(
          db,
          db
            .select(issueFields)
            .from(issues)
            .innerJoin(boards, eq(issues.boardId, boards.id))
            .innerJoin(columns, eq(issues.columnId, columns.id))
            .where(and(eq(issues.boardId, board.id), isNull(issues.archivedAt)))
            .all(),
        );
  const childrenOf = new Map<string, Issue[]>();
  for (const issue of found) {
    if (issue.parentKey)
      childrenOf.set(issue.parentKey, [...(childrenOf.get(issue.parentKey) ?? []), issue]);
  }
  const epics = found.filter((i) => i.type === "epic").sort(byRank);
  const epicKeys = new Set(epics.map((e) => e.key));
  const cards = found
    .filter((i) => i.type !== "epic" && (i.parentKey === null || epicKeys.has(i.parentKey)))
    .sort(byRank);

  const blockers = openBlockers(
    db,
    cards.filter((c) => c.blocked).map((c) => c.id),
  );
  const runIds = cards.flatMap((c) => (c.claim?.runId == null ? [] : [c.claim.runId]));
  const claimRuns = new Map(
    runIds.length
      ? db
          .select()
          .from(runs)
          .where(inArray(runs.id, runIds))
          .all()
          .map((r) => [r.id, r])
      : [],
  );
  const card = (issue: Issue): BoardCard => {
    const run = issue.claim?.runId == null ? undefined : claimRuns.get(issue.claim.runId);
    const stale =
      run !== undefined &&
      run.endedAt === null &&
      (run.staleAt !== null ||
        quietState(run.lastHeartbeatAt, board.staleAfterMinutes, board.deadAfterMinutes, now) !==
          "live");
    return BoardCardSchema.parse({
      ...issue,
      blockedBy: blockers.get(issue.id) ?? [],
      subIssues: progress(childrenOf.get(issue.key) ?? []),
      openQuestions: issue.questions.filter((q) => q.state === "open").length,
      claimHarness: run?.harness ?? null,
      claimStale: stale,
    });
  };

  const health = latestHealth(
    db,
    epics.map((e) => e.id),
  );
  const rows: BoardView["rows"] = epics.map((epic) => {
    const children = childrenOf.get(epic.key) ?? [];
    return {
      epic: BoardEpicSchema.parse({
        ...epic,
        progress: progress(children),
        blocked: children.filter((c) => c.blocked && !isClosed(c)).length,
        health: health.get(epic.id) ?? null,
      }),
      cards: cards.filter((c) => c.parentKey === epic.key).map(card),
    };
  });
  rows.push({ epic: null, cards: cards.filter((c) => c.parentKey === null).map(card) });

  return {
    columns: listColumns(db, board.key).map((column) => ({
      ...column,
      count: cards.filter((c) => c.columnId === column.id).length,
    })),
    rows,
  };
}
