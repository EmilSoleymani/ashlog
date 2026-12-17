import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issues } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  type AskQuestionInput,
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
  listColumns,
  listIssueActivity,
  moveIssue,
  startRun,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-10T10:00:00Z");
const t1 = new Date("2026-12-10T11:00:00Z");
const t2 = new Date("2026-12-10T12:00:00Z");
const t3 = new Date("2026-12-10T13:00:00Z");
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };

const Q: AskQuestionInput = {
  question: "Which database?",
  options: [
    { label: "SQLite", consequence: "One file, no server." },
    { label: "Postgres", consequence: "Needs a server." },
  ],
  recommended: "sqlite",
  reason: "Self-hosters want one file.",
  context: "See ADR 0011.",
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

/** Board ASH with ASH-1 and ASH-2 Ready for agent, and a helper that starts a run and claims one. */
function setup() {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  for (const title of ["Build it", "Other"]) {
    createIssue(
      db,
      DEFAULT_PERSON,
      "ASH",
      { type: "task", title, columnId: firstColumnId(db, "ASH", "todo") },
      t0,
    );
  }
  updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" }, t0);
  const claim = (at = t1): Actor => {
    const agent = { kind: "agent" as const, id: "night-loop" };
    const actor: Actor = { ...agent, runId: startRun(db, agent, RUN, at).id };
    expect(claimNext(db, actor, { boards: ["ASH"] }, at).code).toBe("claimed");
    return actor;
  };
  return { db, claim };
}

describe("questions", () => {
  it("checks 2-4 options with different labels and one recommended option with a reason", () => {
    const { db } = setup();
    const ask = (input: unknown) => () =>
      askQuestion(db, DEFAULT_PERSON, "ASH-2", input as AskQuestionInput, t1);
    const option = (label: string) => ({ label, consequence: `Pick ${label}.` });
    const bad = [
      { ...Q, options: [option("A")] },
      { ...Q, options: ["A", "B", "C", "D", "E"].map(option) },
      { ...Q, options: [option("A"), option("a")], recommended: "A" },
      { ...Q, recommended: "MySQL" },
      { ...Q, reason: " " },
      { ...Q, question: "" },
      { ...Q, options: [option("A"), { label: "B" }], recommended: "A" },
    ];
    for (const input of bad) expect(codeOf(ask(input))).toBe("validation_failed");
    const four = askQuestion(
      db,
      DEFAULT_PERSON,
      "ASH-2",
      { ...Q, options: ["A", "B", "C", "D"].map(option), recommended: "c", context: undefined },
      t1,
    );
    expect(four.question).toMatchObject({ recommended: "C", context: "", state: "open" });
  });

  it("a person asks on any issue: it becomes Needs info and GET issue lists the question", () => {
    const { db } = setup();
    const out = askQuestion(db, DEFAULT_PERSON, "ASH-1", Q, t1);
    expect(out.question).toMatchObject({
      question: "Which database?",
      options: Q.options,
      recommended: "SQLite",
      reason: "Self-hosters want one file.",
      context: "See ADR 0011.",
      state: "open",
      actor: { kind: "person", id: "default" },
      sessionLink: null,
      createdAt: t1.toISOString(),
    });
    expect(out.issue).toMatchObject({ readiness: "needs_info", version: 3 });
    expect(getIssue(db, "ASH-1").questions).toEqual([out.question]);
    const second = askQuestion(db, DEFAULT_PERSON, "ASH-1", { ...Q, question: "Which ORM?" }, t2);
    expect(second.issue.version).toBe(3);
    expect(second.issue.questions.map((q) => q.question)).toEqual([
      "Which database?",
      "Which ORM?",
    ]);
  });

  it("records each question and the readiness change in activity", () => {
    const { db } = setup();
    const { question } = askQuestion(db, DEFAULT_PERSON, "ASH-1", Q, t1);
    const [updated, asked] = listIssueActivity(db, "ASH-1").activity;
    expect(updated).toMatchObject({
      action: "issue.updated",
      changes: { readiness: { from: "ready_for_agent", to: "needs_info" } },
    });
    expect(asked).toMatchObject({
      action: "question.asked",
      questionId: question.id,
      changes: { question: { from: null, to: "Which database?" }, recommended: { to: "SQLite" } },
    });
  });

  it("refuses questions on a closed issue", () => {
    const { db } = setup();
    const done = listColumns(db, "ASH").find((c) => c.category === "done")?.id ?? 0;
    moveIssue(db, DEFAULT_PERSON, "ASH-2", { columnId: done }, t1);
    expect(codeOf(() => askQuestion(db, DEFAULT_PERSON, "ASH-2", Q, t2))).toBe("issue_closed");
  });

  it("an agent cannot ask outside a hand-back, on its held issue or any other", () => {
    const { db, claim } = setup();
    const actor = claim();
    for (const ref of ["ASH-1", "ASH-2"]) {
      expect(codeOf(() => askQuestion(db, actor, ref, Q, t2))).toBe("person_only");
    }
    expect(getIssue(db, "ASH-2").questions).toEqual([]);
  });

  it("readiness stays Needs info while any question is open", () => {
    const { db } = setup();
    askQuestion(db, DEFAULT_PERSON, "ASH-1", Q, t1);
    for (const readiness of ["ready_for_agent", "ready_for_human", "needs_triage"] as const) {
      expect(codeOf(() => updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness }, t2))).toBe(
        "questions_open",
      );
    }
    expect(updateIssue(db, DEFAULT_PERSON, "ASH-1", { title: "Renamed" }, t2).title).toBe(
      "Renamed",
    );
  });
});

describe("needs-a-person hand-back with questions", () => {
  it("ends the claim, sets Needs info and lists the agent's questions with its run", () => {
    const { db, claim } = setup();
    const actor = claim();
    const out = handBack(
      db,
      actor,
      {
        outcome: "needs_person",
        summary: "Two decisions needed.",
        questions: [Q, { ...Q, question: "Which ORM?" }],
      },
      t2,
    );
    expect(out.message).toContain("2 questions");
    expect(out.issue).toMatchObject({ readiness: "needs_info", claim: null });
    expect(out.issue.questions).toHaveLength(2);
    expect(out.issue.questions[0]).toMatchObject({
      actor: { kind: "agent", id: "night-loop", runId: actor.runId },
      sessionLink: RUN.sessionLink,
      state: "open",
    });
    const actions = listIssueActivity(db, "ASH-1").activity.map((a) => a.action);
    expect(actions.slice(0, 3)).toEqual(["issue.handed_back", "question.asked", "question.asked"]);
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      changes: { readiness: { from: "ready_for_agent", to: "needs_info" } },
    });
  });

  it("is not a send-back", () => {
    const { db, claim } = setup();
    handBack(db, claim(), { outcome: "gave_up", summary: "Tests fail." }, t2);
    const sendBacks = () =>
      db.select({ n: issues.sendBacks }).from(issues).where(eq(issues.id, 1)).get()?.n;
    expect(sendBacks()).toBe(1);
    const out = handBack(
      db,
      claim(t2),
      { outcome: "needs_person", summary: "Need a call.", questions: [Q] },
      t3,
    );
    expect(out.issue).toMatchObject({ readiness: "needs_info", statusCategory: "in_progress" });
    expect(sendBacks()).toBe(1);
  });

  it("only a needs_person hand-back takes questions, and each is checked", () => {
    const { db, claim } = setup();
    const actor = claim();
    const pr = ["https://github.com/acme/app/pull/1"];
    for (const outcome of ["done", "gave_up"] as const) {
      const pullRequests = outcome === "done" ? pr : undefined;
      const input = { outcome, summary: "x", pullRequests, questions: [Q] };
      expect(codeOf(() => handBack(db, actor, input, t2))).toBe("validation_failed");
    }
    const bad = {
      outcome: "needs_person" as const,
      summary: "x",
      questions: [{ ...Q, reason: "" }],
    };
    expect(codeOf(() => handBack(db, actor, bad, t2))).toBe("validation_failed");
    const empty = { outcome: "needs_person" as const, summary: "x", questions: [] };
    expect(codeOf(() => handBack(db, actor, empty, t2))).toBe("validation_failed");
    expect(getIssue(db, "ASH-1")).toMatchObject({ questions: [], claim: { runId: actor.runId } });
  });
});
