import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { type Changes, created, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { placeIn } from "./claims.ts";
import { insertComment } from "./comments.ts";
import type { Database } from "./db/index.ts";
import { issues, questions } from "./db/schema.ts";
import { insertEpicNote } from "./epic-notes.ts";
import { AshlogError, issueClosed, notFound, validationFailed } from "./errors.ts";
import { getIssue, type Issue, IssueSchema, isClosed, parse, type Readiness } from "./issues.ts";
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
// question on an issue is open, its readiness is Needs info. Only a person
// answers or withdraws one; questions never expire.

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
  requirePerson(
    actor,
    "An agent asks questions only as part of a needs-a-person hand-back.",
    "Hand back the issue your run holds with outcome needs_person and your questions.",
  );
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
    setReadiness(db, actor, issue, "needs_info", at);
    const after = getIssue(db, issue.id);
    const question = after.questions.at(-1) as Question;
    return { question, issue: after };
  });
}

function requirePerson(actor: Actor, message: string, hint: string): void {
  if (checkActor(actor).kind !== "person") throw new AshlogError("person_only", message, hint);
}

/**
 * Changes an issue's readiness, and its column when `place` says, with one
 * activity entry; nothing when neither changes.
 */
function setReadiness(
  db: Database,
  actor: Actor,
  issue: Issue,
  to: Readiness,
  at: string,
  place?: { columnId: number; rank: string },
): void {
  if (issue.readiness === to && (!place || place.columnId === issue.columnId)) return;
  db.update(issues)
    .set({ readiness: to, ...place, version: issue.version + 1, updatedAt: at })
    .where(eq(issues.id, issue.id))
    .run();
  const after = getIssue(db, issue.id);
  const changes: Changes = {};
  for (const field of ["readiness", "columnId", "status", "rank"] as const) {
    if (issue[field] !== after[field]) changes[field] = { from: issue[field], to: after[field] };
  }
  recordActivity(db, actor, {
    boardId: getBoardRow(db, issue.boardKey).id,
    issueId: issue.id,
    action: "issue.updated",
    changes,
    at,
  });
}

export const ANSWER_MAX = 10_000;

/** What a person sends to answer: an option's label, free text, or both. */
export const AnswerQuestionSchema = z.strictObject({
  /** The label of the option picked. */
  option: text(LABEL_MAX).optional(),
  /** Free text, alone or alongside the option. */
  text: text(ANSWER_MAX).optional(),
  /** Readiness once this answers the last open question; Ready for agent when left out. */
  readiness: z.enum(["ready_for_agent", "ready_for_human", "needs_triage"]).optional(),
  /** Also record the answer as a decided Decision on the issue's epic. */
  recordDecision: z.boolean().default(false),
});
export type AnswerQuestionInput = z.input<typeof AnswerQuestionSchema>;

export const WithdrawQuestionSchema = z.strictObject({
  /** Why the question no longer needs an answer. */
  reason: text(REASON_MAX),
});
export type WithdrawQuestionInput = z.input<typeof WithdrawQuestionSchema>;

/** The question after an answer or withdrawal, and its issue. */
export const QuestionResultSchema = z.object({ question: QuestionSchema, issue: IssueSchema });
export type QuestionResult = z.infer<typeof QuestionResultSchema>;

function text(max: number) {
  return z.string().trim().min(1).max(max);
}

const ANSWER_HINT =
  `option: the label of one of the question's options; text: free text up to ${ANSWER_MAX} ` +
  "characters; send either or both. readiness: optional, ready_for_agent, ready_for_human or " +
  "needs_triage; recordDecision: optional boolean.";

/** Loads an open question and its issue, refusing one already answered or withdrawn. */
function getOpenQuestion(db: Database, id: number): { question: Question; issue: Issue } {
  const row = db
    .select({ issueId: questions.issueId })
    .from(questions)
    .where(eq(questions.id, id))
    .get();
  if (!row) {
    throw notFound(`No question has id ${id}.`, "GET /issues/{ref} lists an issue's questions.");
  }
  const issue = getIssue(db, row.issueId);
  const question = issue.questions.find((q) => q.id === id) as Question;
  if (question.state !== "open") {
    throw new AshlogError(
      "question_closed",
      `Question ${id} on ${issue.key} is already ${question.state}.`,
      "Only an open question can be answered or withdrawn; ask a new one if it needs a decision.",
    );
  }
  return { question, issue };
}

/** Whether any other question on the issue is still open. */
function othersOpen(issue: Issue, id: number): number {
  return issue.questions.filter((q) => q.state === "open" && q.id !== id).length;
}

/** The issue's epic: itself, or the nearest epic up its parent chain. */
function epicOf(db: Database, issue: Issue): Issue {
  let current = issue;
  while (current.type !== "epic" && current.parentKey !== null) {
    current = getIssue(db, current.parentKey);
  }
  if (current.type !== "epic") {
    throw new AshlogError(
      "not_an_epic",
      `${issue.key} sits under no epic, so the answer cannot be recorded as a Decision.`,
      "Answer without recordDecision, or put the issue under an epic first.",
    );
  }
  return current;
}

/**
 * A person answers an open question with one of its options, free text or both.
 * The answer shows on the issue as the person's comment. Answering the last open
 * question takes a Needs info issue to the readiness the person picks, Ready for
 * agent by default; after a withdrawal left it in Needs triage it stays there
 * unless the person picks. With recordDecision the answer becomes a decided
 * Decision on the issue's epic.
 */
export function answerQuestion(
  db: Database,
  actor: Actor,
  id: number,
  input: AnswerQuestionInput,
  now = new Date(),
): QuestionResult {
  requirePerson(actor, "Only a person answers questions.", "Ask a person to answer it.");
  const answer = parse(AnswerQuestionSchema, input, ANSWER_HINT);
  if (answer.option === undefined && answer.text === undefined) {
    throw validationFailed("An answer needs an option, free text or both.", ANSWER_HINT);
  }
  return db.transaction(() => {
    const { question, issue } = getOpenQuestion(db, id);
    const picked =
      answer.option === undefined
        ? null
        : question.options.find((o) => o.label.toLowerCase() === answer.option?.toLowerCase());
    if (picked === undefined) {
      throw validationFailed(
        `Question ${id} has no option "${answer.option}".`,
        `Pick one of: ${question.options.map((o) => o.label).join(", ")}; or answer in text.`,
      );
    }
    const open = othersOpen(issue, id);
    if (answer.readiness !== undefined && open > 0) {
      throw validationFailed(
        `${issue.key} still has ${open} other open question${open === 1 ? "" : "s"}, so readiness cannot change yet.`,
        "Leave readiness out; send it with the answer to the last open question.",
      );
    }
    if (answer.readiness !== undefined && isClosed(issue)) {
      throw issueClosed(
        `Issue ${issue.key} is closed (${issue.status}), so its readiness cannot change.`,
        "Leave readiness out, or move the issue to an open column first.",
      );
    }
    const at = now.toISOString();
    const option = picked?.label ?? null;
    const freeText = answer.text ?? null;
    const lines = [`**Answer** to "${question.question}"${option ? `: **${option}**` : ""}`];
    if (freeText) lines.push(freeText);
    const comment = insertComment(db, actor, issue, lines.join("\n\n"), at);
    let decisionNoteId: number | null = null;
    if (answer.recordDecision) {
      const others = question.options.filter((o) => o.label !== option);
      const note = insertEpicNote(
        db,
        actor,
        epicOf(db, issue),
        "decision",
        {
          title: question.question.slice(0, 200),
          what: [picked ? `${picked.label}: ${picked.consequence}` : null, freeText]
            .filter((part) => part !== null)
            .join("\n\n"),
          why:
            freeText ??
            (option === question.recommended
              ? question.reason
              : `Picked by ${actor.id} on ${issue.key}.`),
          alternatives:
            others.length > 0 ? others.map((o) => `${o.label}: ${o.consequence}`).join("\n") : null,
          state: "decided",
        },
        [issue.id],
        at,
      );
      decisionNoteId = note.id;
    }
    db.update(questions)
      .set({
        state: "answered",
        closedBy: actor.id,
        closedAt: at,
        answerOption: option,
        answerText: freeText,
        answerCommentId: comment.id,
        decisionNoteId,
      })
      .where(and(eq(questions.id, id), eq(questions.state, "open")))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      questionId: id,
      commentId: comment.id,
      action: "question.answered",
      changes: {
        state: { from: "open", to: "answered" },
        option: { from: null, to: option },
        text: { from: null, to: freeText },
      },
      at,
    });
    if (open === 0 && !isClosed(issue)) {
      const to = answer.readiness ?? (issue.readiness === "needs_info" ? "ready_for_agent" : null);
      // A needs-a-person hand-back leaves the issue In progress; back to the top
      // of Todo so claim next can hand it, with the answers, to the next run.
      const back =
        to === "ready_for_agent" && issue.claim === null && issue.statusCategory === "in_progress";
      if (to !== null)
        setReadiness(db, actor, issue, to, at, back ? placeIn(db, issue, "todo") : undefined);
    }
    const after = getIssue(db, issue.id);
    return { question: after.questions.find((q) => q.id === id) as Question, issue: after };
  });
}

/** A person withdraws an open question with a reason; the issue drops to Needs triage. */
export function withdrawQuestion(
  db: Database,
  actor: Actor,
  id: number,
  input: WithdrawQuestionInput,
  now = new Date(),
): QuestionResult {
  requirePerson(actor, "Only a person withdraws questions.", "Ask a person to withdraw it.");
  const { reason } = parse(WithdrawQuestionSchema, input, `reason: 1-${REASON_MAX} characters.`);
  return db.transaction(() => {
    const { issue } = getOpenQuestion(db, id);
    const at = now.toISOString();
    db.update(questions)
      .set({ state: "withdrawn", closedBy: actor.id, closedAt: at, withdrawReason: reason })
      .where(eq(questions.id, id))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      questionId: id,
      action: "question.withdrawn",
      changes: { state: { from: "open", to: "withdrawn" }, reason: { from: null, to: reason } },
      at,
    });
    if (!isClosed(issue)) setReadiness(db, actor, issue, "needs_triage", at);
    const after = getIssue(db, issue.id);
    return { question: after.questions.find((q) => q.id === id) as Question, issue: after };
  });
}
