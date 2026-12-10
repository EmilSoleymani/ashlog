import { eq } from "drizzle-orm";
import { z } from "zod";
import { created, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { issues, questions } from "./db/schema.ts";
import { AshlogError, issueClosed } from "./errors.ts";
import { getIssue, type Issue, IssueSchema, isClosed, parse } from "./issues.ts";
import {
  type AskQuestionInput,
  AskQuestionSchema,
  CONSEQUENCE_MAX,
  CONTEXT_MAX,
  LABEL_MAX,
  QUESTION_MAX,
  type Question,
  QuestionSchema,
  REASON_MAX,
} from "./question-rows.ts";

// Questions (CONTEXT.md: Question; ADR 0004). A person asks on any open issue
// with ask question. An agent asks only on the issue its run holds, as part of
// a needs-a-person hand-back (hand-back.ts), any number at once. While any
// question on an issue is open, its readiness is Needs info.

export const QUESTION_HINT =
  `question 1-${QUESTION_MAX} characters; options: 2-4 of { label 1-${LABEL_MAX}, ` +
  `consequence 1-${CONSEQUENCE_MAX} } with different labels; recommended: the label of one ` +
  `option; reason 1-${REASON_MAX}; context: optional Markdown up to ${CONTEXT_MAX}.`;

export const AskQuestionResultSchema = z.object({
  question: QuestionSchema,
  /** The issue after the question, now Needs info. */
  issue: IssueSchema,
});
export type AskQuestionResult = z.infer<typeof AskQuestionResultSchema>;

/** Checks one question an asker sent. */
export function parseQuestion(input: unknown) {
  return parse(AskQuestionSchema, input, QUESTION_HINT);
}

/**
 * Writes checked questions on an issue, each with a question.asked activity
 * entry, and returns their ids. Leaves readiness to the caller. Call it inside
 * the write's transaction.
 */
export function insertQuestions(
  db: Database,
  actor: Actor,
  issue: Issue,
  asked: z.infer<typeof AskQuestionSchema>[],
  at: string,
): number[] {
  const boardId = getBoardRow(db, issue.boardKey).id;
  const ids: number[] = [];
  for (const q of asked) {
    const label = q.options.find((o) => o.label.toLowerCase() === q.recommended.toLowerCase());
    const stored = {
      question: q.question,
      options: q.options,
      recommended: label?.label ?? q.recommended,
      reason: q.reason,
      context: q.context ?? "",
    };
    const row = db
      .insert(questions)
      .values({
        ...stored,
        issueId: issue.id,
        options: JSON.stringify(q.options),
        actorKind: actor.kind,
        actorId: actor.id,
        runId: actor.kind === "agent" ? (actor.runId ?? null) : null,
        createdAt: at,
      })
      .returning({ id: questions.id })
      .get();
    recordActivity(db, actor, {
      boardId,
      issueId: issue.id,
      questionId: row.id,
      action: "question.asked",
      changes: created(stored, ["question", "options", "recommended", "reason", "context"]),
      at,
    });
    ids.push(row.id);
  }
  return ids;
}

/** A person asks a question on any open issue; its readiness becomes Needs info. */
export function askQuestion(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: AskQuestionInput,
  now = new Date(),
): AskQuestionResult {
  if (checkActor(actor).kind !== "person") {
    throw new AshlogError(
      "person_only",
      "An agent asks questions only as part of a needs-a-person hand-back.",
      "Hand back the issue your run holds with outcome needs_person and your questions.",
    );
  }
  const parsed = parseQuestion(input);
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    if (isClosed(issue)) {
      throw issueClosed(
        `Issue ${issue.key} is closed (${issue.status}), so it takes no questions.`,
        "Move it to an open column first if it needs a decision.",
      );
    }
    const at = now.toISOString();
    insertQuestions(db, actor, issue, [parsed], at);
    if (issue.readiness !== "needs_info") {
      db.update(issues)
        .set({ readiness: "needs_info", version: issue.version + 1, updatedAt: at })
        .where(eq(issues.id, issue.id))
        .run();
      recordActivity(db, actor, {
        boardId: getBoardRow(db, issue.boardKey).id,
        issueId: issue.id,
        action: "issue.updated",
        changes: { readiness: { from: issue.readiness, to: "needs_info" } },
        at,
      });
    }
    const after = getIssue(db, issue.id);
    const question = after.questions.at(-1) as Question;
    return { question, issue: after };
  });
}
