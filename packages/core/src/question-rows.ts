import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { ActorSchema } from "./actors.ts";
import type { Database } from "./db/index.ts";
import { QUESTION_STATES, questions, runs } from "./db/schema.ts";

// The shape of a question and how issues read theirs. Kept apart from
// questions.ts so issues.ts can embed questions without an import cycle.

export { QUESTION_STATES };
export type QuestionState = (typeof QUESTION_STATES)[number];

export const QUESTION_MAX = 1000;
export const LABEL_MAX = 100;
export const CONSEQUENCE_MAX = 500;
export const REASON_MAX = 2000;
export const CONTEXT_MAX = 65_536;

const text = (max: number) => z.string().trim().min(1).max(max);

export const QuestionOptionSchema = z.strictObject({
  /** A short name for the choice, unique within the question. */
  label: text(LABEL_MAX),
  /** What happens if the person picks it. */
  consequence: text(CONSEQUENCE_MAX),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

/** The fields an asker sends, before the checks across them (see AskQuestionSchema). */
export const AskQuestionFieldsSchema = z.strictObject({
  question: text(QUESTION_MAX),
  options: z.array(QuestionOptionSchema).min(2).max(4),
  /** The label of the option the asker recommends. */
  recommended: text(LABEL_MAX),
  /** Why that option. */
  reason: text(REASON_MAX),
  /** Markdown background for the person deciding. */
  context: z.string().max(CONTEXT_MAX).optional(),
});

/** What an asker sends: the question, 2-4 options, the recommended one with a reason, and context. */
export const AskQuestionSchema = AskQuestionFieldsSchema.superRefine((q, ctx) => {
  const labels = q.options.map((o) => o.label.toLowerCase());
  if (new Set(labels).size !== labels.length) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "option labels must differ" });
  }
  if (!labels.includes(q.recommended.toLowerCase())) {
    ctx.addIssue({
      code: "custom",
      path: ["recommended"],
      message: "must be the label of one of the options",
    });
  }
});
export type AskQuestionInput = z.input<typeof AskQuestionSchema>;

export const QuestionSchema = z.object({
  id: z.number().int(),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), consequence: z.string() })),
  /** The label of the recommended option. */
  recommended: z.string(),
  reason: z.string(),
  /** Markdown. */
  context: z.string(),
  /** open until a person answers or withdraws it. */
  state: z.enum(QUESTION_STATES),
  /** Who asked; an agent's question carries its run. */
  actor: ActorSchema,
  /** The session link of the agent run that asked, or null for a person. */
  sessionLink: z.string().nullable(),
  createdAt: z.string(),
  /** The person's answer; null unless state is answered. */
  answer: z
    .object({
      /** The label of the option picked, or null for a free-text answer. */
      option: z.string().nullable(),
      /** Free text, alone or alongside the option; null when none. */
      text: z.string().nullable(),
      actor: ActorSchema,
      at: z.string(),
      /** The comment that shows the answer on the issue. */
      commentId: z.number().int(),
      /** The Decision recorded on the epic, or null when not asked for. */
      decisionNoteId: z.number().int().nullable(),
    })
    .nullable(),
  /** Why a person withdrew it; null unless state is withdrawn. */
  withdrawal: z.object({ reason: z.string(), actor: ActorSchema, at: z.string() }).nullable(),
});
export type Question = z.infer<typeof QuestionSchema>;

/** The questions of each issue, oldest first, keyed by issue id. */
export function questionsByIssue(db: Database, issueIds: number[]): Map<number, Question[]> {
  const byIssue = new Map<number, Question[]>();
  if (issueIds.length === 0) return byIssue;
  const rows = db
    .select({ row: questions, sessionLink: runs.sessionLink })
    .from(questions)
    .leftJoin(runs, eq(questions.runId, runs.id))
    .where(inArray(questions.issueId, issueIds))
    .orderBy(asc(questions.id))
    .all();
  for (const { row, sessionLink } of rows) {
    const question: Question = {
      id: row.id,
      question: row.question,
      options: JSON.parse(row.options) as QuestionOption[],
      recommended: row.recommended,
      reason: row.reason,
      context: row.context,
      state: row.state,
      actor:
        row.runId === null
          ? { kind: row.actorKind, id: row.actorId }
          : { kind: row.actorKind, id: row.actorId, runId: row.runId },
      sessionLink: sessionLink ?? null,
      createdAt: row.createdAt,
      answer: null,
      withdrawal: null,
    };
    const closer = { kind: "person" as const, id: row.closedBy ?? "" };
    const at = row.closedAt ?? "";
    if (row.state === "answered") {
      question.answer = {
        option: row.answerOption,
        text: row.answerText,
        actor: closer,
        at,
        commentId: row.answerCommentId ?? 0,
        decisionNoteId: row.decisionNoteId,
      };
    } else if (row.state === "withdrawn") {
      question.withdrawal = { reason: row.withdrawReason ?? "", actor: closer, at };
    }
    byIssue.set(row.issueId, [...(byIssue.get(row.issueId) ?? []), question]);
  }
  return byIssue;
}
