import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { recordActivity } from "./activity.ts";
import type { Actor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { claimChanges, placeIn } from "./claims.ts";
import { CommentSchema, commentsSince } from "./comments.ts";
import type { Database } from "./db/index.ts";
import { boards, columns, issues, MODEL_TIERS } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import { effectiveModelTier, getIssue, IssueSchema, issueFields, parse } from "./issues.ts";
import { ReworkReviewSchema, reworkReviews } from "./pull-request-rows.ts";
import { QuestionSchema } from "./question-rows.ts";
import { requireAgent, requireRun } from "./runs.ts";

// Claim next (CONTEXT.md: Claim next, Pickable; ADR 0003, ADR 0008). The one
// call an agent run makes to get work: in a single transaction the server picks
// the highest-ranked pickable issue on the boards the run names, rework before
// fresh issues (ADR 0007), claims it for the run and moves it to In progress. A run holds at most one claim.

const BOARDS_MAX = 50;

export const ClaimNextSchema = z.strictObject({
  /** The keys of the boards to pick from. */
  boards: z.array(z.string().trim().min(1)).min(1).max(BOARDS_MAX),
  /** Only issues of these model tiers, never falling back; higher tiers first. */
  modelTiers: z.array(z.enum(MODEL_TIERS)).min(1).optional(),
});
export type ClaimNextInput = z.input<typeof ClaimNextSchema>;

/** A comment made since the issue's last done hand-back, for the run to read and consider. */
export const NewCommentSchema = CommentSchema.extend({ new: z.literal(true) });

export const ClaimNextResultSchema = z.object({
  /** claimed, or nothing_pickable when no issue on the named boards (and tiers) is pickable. */
  code: z.enum(["claimed", "nothing_pickable"]),
  /** The claimed issue, now in progress; null when nothing was pickable. */
  issue: IssueSchema.nullable(),
  /** Comments made since the issue's last done hand-back, oldest first, each marked new. */
  comments: z.array(NewCommentSchema),
  /** Questions answered since the issue's last done hand-back, oldest first: the decisions to build on. */
  answeredQuestions: z.array(QuestionSchema),
  /** For rework, the changes-requested reviews since the last done hand-back, oldest first, each with its pull request; else empty. */
  reviews: z.array(ReworkReviewSchema),
  /** What happened, in a sentence. */
  message: z.string(),
});
export type ClaimNextResult = z.infer<typeof ClaimNextResultSchema>;

const HINT = `boards: 1-${BOARDS_MAX} board keys; modelTiers: optional, any of ${MODEL_TIERS.join(", ")}.`;

/** Open (CONTEXT.md: Closed): outside the Done and Canceled categories. */
const OPEN = sql`not in ('done', 'canceled')`;

// Pickable (CONTEXT.md). An archived child or blocker still counts as open
// until it is closed, as everywhere else.
const pickable = [
  eq(issues.readiness, "ready_for_agent"),
  or(
    eq(columns.category, "todo"),
    and(eq(columns.category, "in_review"), sql`${issueFields.needsRework} = 1`),
  ),
  sql`${issueFields.blocked} = 0`,
  isNull(issues.claimActorKind),
  isNull(issues.archivedAt),
  isNull(boards.archivedAt),
  ne(issues.type, "epic"),
  sql`not exists (select 1 from issues ch join columns cc on cc.id = ch.column_id
    where ch.parent_id = ${issues.id} and cc.category ${OPEN})`,
];

/** Rework comes before fresh issues (ADR 0007), also when a send-back put it in Todo. */
const reworkFirst = desc(issueFields.needsRework);

/** Frontier, then Standard, then Light. */
const tierOrder = sql`case ${effectiveModelTier} when 'frontier' then 0 when 'standard' then 1 else 2 end`;

/**
 * Claims the next pickable issue for the run the actor carries. Issues that need
 * rework come before fresh ones. Then, without tiers the highest rank across the
 * named boards wins; with tiers only issues of those tiers count, rework too,
 * higher tier first, then rank. A run that already holds a
 * claim is refused. When nothing is pickable the result carries no issue and
 * the code nothing_pickable.
 */
export function claimNext(
  db: Database,
  actor: Actor,
  input: ClaimNextInput,
  now = new Date(),
): ClaimNextResult {
  requireAgent(actor, "claim next");
  const query = parse(ClaimNextSchema, input, HINT);
  const boardIds = query.boards.map((key) => getBoardRow(db, key).id);
  // BEGIN IMMEDIATE takes SQLite's write lock before the first read, so two
  // connections can never pick the same issue or give one run two claims.
  return db.transaction(
    () => {
      const run = requireRun(db, actor, actor.runId, now);
      const runId = run.runId as number;
      const held = db
        .select({ number: issues.number, boardKey: boards.key })
        .from(issues)
        .innerJoin(boards, eq(issues.boardId, boards.id))
        .where(eq(issues.claimRunId, runId))
        .get();
      if (held) {
        throw new AshlogError(
          "run_holds_claim",
          `Run ${runId} already holds ${held.boardKey}-${held.number}; a run holds one claim at a time.`,
          "Hand it back first, or start another run for parallel work.",
        );
      }
      const tiers = query.modelTiers;
      const next = db
        .select({ id: issues.id })
        .from(issues)
        .innerJoin(boards, eq(issues.boardId, boards.id))
        .innerJoin(columns, eq(issues.columnId, columns.id))
        .where(
          and(
            inArray(issues.boardId, boardIds),
            ...pickable,
            tiers ? inArray(effectiveModelTier, tiers) : undefined,
          ),
        )
        .orderBy(reworkFirst, ...(tiers ? [asc(tierOrder)] : []), desc(issues.rank), asc(issues.id))
        .get();
      const tierText = tiers ? ` of tier ${tiers.join(", ")}` : "";
      if (!next) {
        return {
          code: "nothing_pickable" as const,
          issue: null,
          comments: [],
          answeredQuestions: [],
          reviews: [],
          message: `No issue${tierText} is pickable on ${query.boards.join(", ")}.`,
        };
      }
      const issue = getIssue(db, next.id);
      const at = now.toISOString();
      db.update(issues)
        .set({
          ...placeIn(db, issue, "in_progress"),
          claimActorKind: "agent",
          claimActorId: actor.id,
          claimRunId: runId,
          claimedAt: at,
          version: issue.version + 1,
          updatedAt: at,
        })
        .where(eq(issues.id, issue.id))
        .run();
      const claimed = getIssue(db, issue.id);
      recordActivity(db, run, {
        boardId: getBoardRow(db, issue.boardKey).id,
        issueId: issue.id,
        action: "issue.claimed",
        changes: claimChanges(issue, claimed),
        at,
      });
      const since = db
        .select({ at: issues.doneHandedBackAt })
        .from(issues)
        .where(eq(issues.id, issue.id))
        .get();
      const reviews = reworkReviews(db, issue.id, since?.at ?? null);
      return {
        code: "claimed" as const,
        issue: claimed,
        comments: commentsSince(db, claimed, since?.at ?? null).map((c) => ({
          ...c,
          new: true as const,
        })),
        answeredQuestions: claimed.questions.filter(
          (q) => q.answer !== null && (since?.at == null || q.answer.at > since.at),
        ),
        reviews,
        message: `Claimed ${claimed.key} for run ${runId}.${
          reviews.length > 0
            ? " It needs rework: address the reviews on its existing pull requests, then hand back done again."
            : ""
        }`,
      };
    },
    { behavior: "immediate" },
  );
}
