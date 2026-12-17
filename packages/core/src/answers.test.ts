import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  type AskQuestionInput,
  answerQuestion,
  askQuestion,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  firstColumnId,
  getIssue,
  handBack,
  listComments,
  listEpicNotes,
  listIssueActivity,
  setParent,
  startRun,
  updateIssue,
  withdrawQuestion,
} from "./index.ts";

const t0 = new Date("2026-12-10T10:00:00Z");
const t1 = new Date("2026-12-10T11:00:00Z");
const t2 = new Date("2026-12-10T12:00:00Z");
const t3 = new Date("2026-12-10T13:00:00Z");
const t4 = new Date("2026-12-10T14:00:00Z");
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };

const Q: AskQuestionInput = {
  question: "Which database?",
  options: [
    { label: "SQLite", consequence: "One file, no server." },
    { label: "Postgres", consequence: "Needs a server." },
  ],
  recommended: "SQLite",
  reason: "Self-hosters want one file.",
};

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

/** Board ASH: epic ASH-1 with task ASH-2 under it (Ready for agent), and ASH-3 with no epic. */
function setup() {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "epic", title: "Storage" }, t0);
  createIssue(
    db,
    DEFAULT_PERSON,
    "ASH",
    {
      type: "task",
      title: "Pick a database",
      columnId: firstColumnId(db, "ASH", "todo"),
    },
    t0,
  );
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Loose" }, t0);
  setParent(db, DEFAULT_PERSON, "ASH-2", { parent: "ASH-1" }, t0);
  updateIssue(db, DEFAULT_PERSON, "ASH-2", { readiness: "ready_for_agent" }, t0);
  const run = (at: Date): Actor => {
    const agent = { kind: "agent" as const, id: "night-loop" };
    return { ...agent, runId: startRun(db, agent, RUN, at).id };
  };
  const ask = (ref = "ASH-2", input: AskQuestionInput = Q, at = t1) =>
    askQuestion(db, DEFAULT_PERSON, ref, input, at).question.id;
  return { db, run, ask };
}

describe("answering a question", () => {
  it("by option: stored on the question and shown as the person's comment", () => {
    const { db, ask } = setup();
    const id = ask();
    const out = answerQuestion(db, DEFAULT_PERSON, id, { option: "sqlite" }, t2);
    expect(out.question).toMatchObject({
      state: "answered",
      answer: {
        option: "SQLite",
        text: null,
        actor: { kind: "person", id: "default" },
        at: t2.toISOString(),
        decisionNoteId: null,
      },
      withdrawal: null,
    });
    const [comment] = listComments(db, "ASH-2").comments;
    expect(comment).toMatchObject({
      id: out.question.answer?.commentId,
      body: '**Answer** to "Which database?": **SQLite**',
      actor: { kind: "person", id: "default" },
    });
  });

  it("by free text, or an option with text; one of them is required", () => {
    const { db, ask } = setup();
    const a = ask();
    const b = ask("ASH-2", { ...Q, question: "Which ORM?" });
    expect(codeOf(() => answerQuestion(db, DEFAULT_PERSON, a, {}, t2))).toBe("validation_failed");
    expect(codeOf(() => answerQuestion(db, DEFAULT_PERSON, a, { option: "MySQL" }, t2))).toBe(
      "validation_failed",
    );
    const free = answerQuestion(db, DEFAULT_PERSON, a, { text: "Use DuckDB." }, t2).question;
    expect(free.answer).toMatchObject({ option: null, text: "Use DuckDB." });
    const both = answerQuestion(db, DEFAULT_PERSON, b, { option: "Postgres", text: "Later." }, t3);
    expect(both.question.answer).toMatchObject({ option: "Postgres", text: "Later." });
    expect(listComments(db, "ASH-2").comments.map((c) => c.body)).toEqual([
      '**Answer** to "Which database?"\n\nUse DuckDB.',
      '**Answer** to "Which ORM?": **Postgres**\n\nLater.',
    ]);
  });

  it("person tokens only", () => {
    const { db, ask, run } = setup();
    const id = ask();
    const agent = run(t2);
    expect(codeOf(() => answerQuestion(db, agent, id, { option: "SQLite" }, t2))).toBe(
      "person_only",
    );
    expect(codeOf(() => withdrawQuestion(db, agent, id, { reason: "x" }, t2))).toBe("person_only");
  });

  it("the last answer sets Ready for agent; earlier ones leave Needs info", () => {
    const { db, ask } = setup();
    const a = ask();
    const b = ask("ASH-2", { ...Q, question: "Which ORM?" });
    const first = answerQuestion(db, DEFAULT_PERSON, a, { option: "SQLite" }, t2);
    expect(first.issue.readiness).toBe("needs_info");
    const last = answerQuestion(db, DEFAULT_PERSON, b, { option: "SQLite" }, t3);
    expect(last.issue.readiness).toBe("ready_for_agent");
    const [updated, answered] = listIssueActivity(db, "ASH-2").activity;
    expect(updated).toMatchObject({
      action: "issue.updated",
      changes: { readiness: { from: "needs_info", to: "ready_for_agent" } },
    });
    expect(answered).toMatchObject({
      action: "question.answered",
      questionId: b,
      changes: { state: { from: "open", to: "answered" }, option: { to: "SQLite" } },
    });
  });

  it("or the readiness the person picks, sent with the last answer only", () => {
    const { db, ask } = setup();
    const a = ask();
    const b = ask("ASH-2", { ...Q, question: "Which ORM?" });
    const early = () =>
      answerQuestion(db, DEFAULT_PERSON, a, { option: "SQLite", readiness: "needs_triage" }, t2);
    expect(codeOf(early)).toBe("validation_failed");
    answerQuestion(db, DEFAULT_PERSON, a, { option: "SQLite" }, t2);
    const out = answerQuestion(
      db,
      DEFAULT_PERSON,
      b,
      { text: "A person should do this.", readiness: "ready_for_human" },
      t3,
    );
    expect(out.issue.readiness).toBe("ready_for_human");
  });

  it("refuses a question already answered or withdrawn, and unknown ids", () => {
    const { db, ask } = setup();
    const a = ask();
    const b = ask("ASH-2", { ...Q, question: "Which ORM?" });
    answerQuestion(db, DEFAULT_PERSON, a, { option: "SQLite" }, t2);
    withdrawQuestion(db, DEFAULT_PERSON, b, { reason: "Moot." }, t2);
    for (const id of [a, b]) {
      expect(codeOf(() => answerQuestion(db, DEFAULT_PERSON, id, { option: "SQLite" }, t3))).toBe(
        "question_closed",
      );
      expect(codeOf(() => withdrawQuestion(db, DEFAULT_PERSON, id, { reason: "x" }, t3))).toBe(
        "question_closed",
      );
    }
    expect(codeOf(() => answerQuestion(db, DEFAULT_PERSON, 99, { text: "x" }, t3))).toBe(
      "not_found",
    );
  });
});

describe("record as a Decision on the epic", () => {
  it("is off by default and adds a decided Decision when asked", () => {
    const { db, ask } = setup();
    answerQuestion(db, DEFAULT_PERSON, ask(), { option: "SQLite" }, t2);
    expect(listEpicNotes(db, "ASH-1").notes).toEqual([]);
    const id = ask("ASH-2", { ...Q, question: "Which ORM?" }, t2);
    const out = answerQuestion(
      db,
      DEFAULT_PERSON,
      id,
      { option: "SQLite", recordDecision: true },
      t3,
    );
    const [note] = listEpicNotes(db, "ASH-1").notes;
    expect(out.question.answer?.decisionNoteId).toBe(note?.id);
    expect(note).toMatchObject({
      kind: "decision",
      title: "Which ORM?",
      what: "SQLite: One file, no server.",
      why: "Self-hosters want one file.",
      alternatives: "Postgres: Needs a server.",
      state: "decided",
      relatedIssues: ["ASH-2"],
    });
  });

  it("uses free text as the why, and needs an epic above the issue", () => {
    const { db, ask } = setup();
    const id = ask();
    const out = answerQuestion(
      db,
      DEFAULT_PERSON,
      id,
      { option: "Postgres", text: "We expect many writers.", recordDecision: true },
      t2,
    );
    expect(listEpicNotes(db, "ASH-1").notes[0]).toMatchObject({
      what: "Postgres: Needs a server.\n\nWe expect many writers.",
      why: "We expect many writers.",
    });
    expect(out.question.state).toBe("answered");
    const loose = ask("ASH-3");
    const noEpic = () =>
      answerQuestion(db, DEFAULT_PERSON, loose, { option: "SQLite", recordDecision: true }, t3);
    expect(codeOf(noEpic)).toBe("not_an_epic");
    expect(getIssue(db, "ASH-3").questions[0]?.state).toBe("open");
    expect(listComments(db, "ASH-3").comments).toEqual([]);
  });
});

describe("withdrawing a question", () => {
  it("needs a reason and drops the issue to Needs triage", () => {
    const { db, ask } = setup();
    const id = ask();
    expect(codeOf(() => withdrawQuestion(db, DEFAULT_PERSON, id, { reason: " " }, t2))).toBe(
      "validation_failed",
    );
    const out = withdrawQuestion(db, DEFAULT_PERSON, id, { reason: "Decided elsewhere." }, t2);
    expect(out.question).toMatchObject({
      state: "withdrawn",
      answer: null,
      withdrawal: { reason: "Decided elsewhere.", actor: DEFAULT_PERSON, at: t2.toISOString() },
    });
    expect(out.issue.readiness).toBe("needs_triage");
    expect(listIssueActivity(db, "ASH-2").activity[1]).toMatchObject({
      action: "question.withdrawn",
      changes: { reason: { from: null, to: "Decided elsewhere." } },
    });
  });

  it("a later last answer keeps Needs triage unless the person picks", () => {
    const { db, ask } = setup();
    const a = ask();
    const b = ask("ASH-2", { ...Q, question: "Which ORM?" });
    withdrawQuestion(db, DEFAULT_PERSON, a, { reason: "Moot." }, t2);
    const out = answerQuestion(db, DEFAULT_PERSON, b, { option: "SQLite" }, t3);
    expect(out.issue.readiness).toBe("needs_triage");
  });

  it("questions never expire: still open much later", () => {
    const { db, ask } = setup();
    const id = ask();
    const later = new Date("2027-12-10T10:00:00Z");
    expect(getIssue(db, "ASH-2").questions[0]?.state).toBe("open");
    expect(answerQuestion(db, DEFAULT_PERSON, id, { option: "SQLite" }, later).question.state).toBe(
      "answered",
    );
  });
});

describe("claim next after answers", () => {
  it("returns the issue to Todo and hands the answered questions to the next run", () => {
    const { db, run } = setup();
    const first = run(t1);
    expect(claimNext(db, first, { boards: ["ASH"] }, t1).issue?.key).toBe("ASH-2");
    const asked = handBack(
      db,
      first,
      { outcome: "needs_person", summary: "Need a call.", questions: [Q] },
      t2,
    );
    expect(asked.issue.statusCategory).toBe("in_progress");
    const id = asked.issue.questions[0]?.id ?? 0;
    const out = answerQuestion(db, DEFAULT_PERSON, id, { option: "Postgres" }, t3);
    expect(out.issue).toMatchObject({ readiness: "ready_for_agent", statusCategory: "todo" });
    const next = claimNext(db, run(t4), { boards: ["ASH"] }, t4);
    expect(next.issue?.key).toBe("ASH-2");
    expect(next.answeredQuestions).toHaveLength(1);
    expect(next.answeredQuestions[0]).toMatchObject({
      question: "Which database?",
      answer: { option: "Postgres" },
    });
  });
});
