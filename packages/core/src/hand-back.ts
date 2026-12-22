import { eq } from "drizzle-orm";
import { z } from "zod";
import { recordActivity } from "./activity.ts";
import type { Actor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { claimChanges, placeIn, sendBack } from "./claims.ts";
import { CommentSchema, commentBody, insertComment } from "./comments.ts";
import type { Database } from "./db/index.ts";
import { issues } from "./db/schema.ts";
import { moveDoneOnMerge } from "./done-on-merge.ts";
import { AshlogError, validationFailed } from "./errors.ts";
import { getIssue, type Issue, IssueSchema, parse } from "./issues.ts";
import type { Notifier } from "./notifications.ts";
import { linkHandedBack, PullRequestUrlSchema } from "./pull-requests.ts";
import { AskQuestionSchema } from "./question-rows.ts";
import { insertQuestions, QUESTION_HINT } from "./questions.ts";
import { requireAgent, requireRun } from "./runs.ts";

// Hand back (CONTEXT.md: Hand back, Send-back; ADR 0003, ADR 0007). How a run
// ends its claim, always with a summary posted as the run's comment: done moves
// the issue to In review with its pull requests (linkHandedBack), needs a person sets
// Needs info when it asks questions (ADR 0004) and Ready for human when the
// work itself needs a person, gave up is a send-back. Each pull request becomes a
// linked pull request record, which the poller keeps in sync.

export const HAND_BACK_OUTCOMES = ["done", "needs_person", "gave_up"] as const;
const PULL_REQUESTS_MAX = 20;

export const HandBackSchema = z.strictObject({
  /** done (to In review), needs_person (Needs info with questions, else Ready for human) or gave_up (a send-back). */
  outcome: z.enum(HAND_BACK_OUTCOMES),
  /** What the run did and why it ends here, in Markdown; posted as the run's comment. */
  summary: commentBody,
  /** Done only: every pull request for the issue. Ones already linked to it, or naming the run in their Ashlog-Run trailer, count too. */
  pullRequests: z.array(PullRequestUrlSchema).max(PULL_REQUESTS_MAX).optional(),
  /** needs_person only: questions for a person, any number; the issue waits in Needs info. */
  questions: z.array(AskQuestionSchema).min(1).optional(),
});
export type HandBackInput = z.input<typeof HandBackSchema>;

export const HandBackResultSchema = z.object({
  outcome: z.enum(HAND_BACK_OUTCOMES),
  /** The issue as the hand-back left it, no longer claimed. */
  issue: IssueSchema,
  /** The summary, posted as the run's comment. */
  comment: CommentSchema,
  /** Repos of the issue that got no pull request, also named in the comment; empty unless done. */
  missingRepos: z.array(z.string()),
  /** What happened, in a sentence. */
  message: z.string(),
});
export type HandBackResult = z.infer<typeof HandBackResultSchema>;

const HINT =
  "outcome: done, needs_person or gave_up; summary: Markdown, 1-65536 characters; " +
  `pullRequests: for done only, up to ${PULL_REQUESTS_MAX} URLs like https://github.com/owner/repo/pull/12; ` +
  `questions: for needs_person only, one or more, each ${QUESTION_HINT}`;

/** The issue the run holds, or issue_not_claimed. */
function heldIssue(db: Database, runId: number): Issue {
  const held = db.select({ id: issues.id }).from(issues).where(eq(issues.claimRunId, runId)).get();
  if (!held) {
    throw new AshlogError(
      "issue_not_claimed",
      `Run ${runId} holds no claim to hand back.`,
      "Get an issue with claim next first.",
    );
  }
  return getIssue(db, held.id);
}

const unclaimed = {
  claimActorKind: null,
  claimActorId: null,
  claimRunId: null,
  claimedAt: null,
};

/**
 * Ends the claim of the run the actor carries, with a summary and an outcome.
 * Questions are sent to the board's channels once the hand-back is written.
 */
export function handBack(
  db: Database,
  actor: Actor,
  input: HandBackInput,
  now = new Date(),
  notifier?: Notifier,
): HandBackResult {
  requireAgent(actor, "hand back");
  const parsed = parse(HandBackSchema, input, HINT);
  const pulls = [...new Set(parsed.pullRequests ?? [])];
  if (parsed.outcome !== "done" && pulls.length > 0) {
    throw validationFailed(
      "Only a done hand-back lists pull requests.",
      "Leave pullRequests out, or hand back done once every pull request is open.",
    );
  }
  if (parsed.outcome !== "needs_person" && parsed.questions) {
    throw validationFailed(
      "Only a needs_person hand-back asks questions.",
      "Hand back with outcome needs_person to ask, or leave questions out.",
    );
  }
  const asked = parsed.questions ?? [];
  let notice: Parameters<Notifier["notify"]>[0] | undefined;
  const result = db.transaction((): HandBackResult => {
    const run = requireRun(db, actor, actor.runId, now);
    const runId = run.runId as number;
    const issue = heldIssue(db, runId);
    const at = now.toISOString();
    const done = parsed.outcome === "done";
    const linked = done ? linkHandedBack(db, issue, runId, pulls, at) : undefined;
    const missingRepos = linked?.missingRepos ?? [];
    const missing =
      missingRepos.length > 0 ? `No pull request on ${missingRepos.join(", ")}.` : undefined;
    const summary = missing ? `${parsed.summary}\n\n${missing}` : parsed.summary;
    const comment = insertComment(db, run, issue, summary, at);
    const outcome = { outcome: { from: null, to: parsed.outcome } };
    if (parsed.outcome === "gave_up") {
      const sent = sendBack(db, run, issue, at, outcome);
      return {
        outcome: parsed.outcome,
        issue: sent,
        comment,
        missingRepos,
        message: `Gave up on ${issue.key}: sent back to ${sent.status}.`,
      };
    }
    db.update(issues)
      .set({
        ...unclaimed,
        ...(done
          ? { ...placeIn(db, issue, "in_review"), sendBacks: 0, doneHandedBackAt: at }
          : {
              readiness: asked.length > 0 ? ("needs_info" as const) : ("ready_for_human" as const),
            }),
        version: issue.version + 1,
        updatedAt: at,
      })
      .where(eq(issues.id, issue.id))
      .run();
    const questionIds = insertQuestions(db, run, issue, asked, at);
    if (questionIds.length > 0) {
      notice = { event: "question_asked", issueId: issue.id, runId, questionIds };
    }
    const handedBack = getIssue(db, issue.id);
    recordActivity(db, run, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      action: "issue.handed_back",
      changes: {
        ...outcome,
        ...claimChanges(issue, handedBack),
        ...(done
          ? { pullRequests: { from: issue.pullRequests, to: handedBack.pullRequests } }
          : {}),
      },
      at,
    });
    // Its pull requests may all have been merged while the run held the claim.
    const after = done && moveDoneOnMerge(db, issue.id, at) ? getIssue(db, issue.id) : handedBack;
    return {
      outcome: parsed.outcome,
      issue: after,
      comment,
      missingRepos,
      message: done
        ? [
            `Handed back ${issue.key} done: now in ${after.status}.`,
            ...(missing ? [missing] : []),
            ...(linked?.removed.length
              ? [`Left unlinked, because the link was removed: ${linked.removed.join(", ")}.`]
              : []),
          ].join(" ")
        : asked.length > 0
          ? `Handed back ${issue.key} with ${asked.length} question${asked.length === 1 ? "" : "s"}: it waits in Needs info.`
          : `Handed back ${issue.key}: it needs a person (Ready for human).`,
    };
  });
  if (notice) notifier?.notify(notice);
  return result;
}
