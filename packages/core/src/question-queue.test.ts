import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { questions } from "./db/schema.ts";
import {
  AshlogError,
  type AskQuestionInput,
  addBlocker,
  archiveBoard,
  archiveIssue,
  askQuestion,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  listColumns,
  moveIssue,
  questionQueue,
  waitingBehind,
} from "./index.ts";

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-10T10:00:00Z");
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

const Q: AskQuestionInput = {
  question: "Which way?",
  options: [
    { label: "Left", consequence: "Go left." },
    { label: "Right", consequence: "Go right." },
  ],
  recommended: "Left",
  reason: "Shorter.",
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

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  createBoard(db, person, { key: "OPS", name: "Ops" }, t0);
  const add = (n: number, board = "ASH") => {
    for (let i = 0; i < n; i++)
      createIssue(db, person, board, { type: "task", title: `T${i}` }, t0);
  };
  const ask = (key: string, minutes: number, question = Q.question) =>
    askQuestion(db, person, key, { ...Q, question }, at(minutes)).question;
  const block = (key: string, blocker: string) => addBlocker(db, person, key, { blocker }, t0);
  const close = (key: string) => {
    const done = listColumns(db, getIssue(db, key).boardKey).find((c) => c.category === "done");
    moveIssue(db, person, key, { columnId: done?.id }, t0);
  };
  const keys = (page = questionQueue(db)) => page.questions.map((q) => q.issue.key);
  return { db, add, ask, block, close, keys };
}

describe("question queue", () => {
  it("counts open issues waiting behind, transitively and each once, walking only open ones", () => {
    const { db, add, block, close } = setup();
    add(8);
    // ASH-1 holds up ASH-4 and ASH-5, both holding up ASH-6 (counted once).
    block("ASH-4", "ASH-1");
    block("ASH-5", "ASH-1");
    block("ASH-6", "ASH-4");
    block("ASH-6", "ASH-5");
    // ASH-2 holds up ASH-7, which is Done, so ASH-8 behind it does not wait on ASH-2.
    block("ASH-7", "ASH-2");
    block("ASH-8", "ASH-7");
    close("ASH-7");
    // ASH-3 holds up ASH-8 directly.
    block("ASH-8", "ASH-3");
    const ids = [1, 2, 3, 6].map((n) => getIssue(db, `ASH-${n}`).id);
    expect([...waitingBehind(db, ids).values()]).toEqual([3, 0, 1, 0]);
    // An archived issue holds nothing up either.
    archiveIssue(db, person, "ASH-4", t0);
    expect(waitingBehind(db, ids).get(ids[0] as number)).toBe(2);
  });

  it("orders by issues waiting behind, then oldest, then highest rank", () => {
    const { db, add, ask, block, keys } = setup();
    add(10);
    add(1, "OPS");
    block("ASH-4", "ASH-1");
    block("ASH-5", "ASH-4");
    block("ASH-6", "ASH-3");
    ask("ASH-2", 0); // nothing waiting, oldest of those
    ask("ASH-1", 5); // two waiting
    ask("ASH-3", 1); // one waiting
    ask("OPS-1", 2); // nothing waiting
    ask("ASH-10", 3); // nothing waiting, same time as ASH-9: rank decides
    ask("ASH-9", 3);
    const page = questionQueue(db);
    expect(keys(page)).toEqual(["ASH-1", "ASH-3", "ASH-2", "OPS-1", "ASH-9", "ASH-10"]);
    expect(page.questions.map((q) => q.waiting)).toEqual([2, 1, 0, 0, 0, 0]);
    expect(page).toMatchObject({ total: 6, nextCursor: null });
    expect(page.questions[0]).toMatchObject({
      question: { question: Q.question, state: "open", recommended: "Left" },
      issue: { key: "ASH-1", readiness: "needs_info", status: "Backlog" },
    });
    moveIssue(db, person, "ASH-10", { position: "top" }, t0);
    expect(keys().slice(-2)).toEqual(["ASH-10", "ASH-9"]);
  });

  it("lists only open questions, on chosen boards, leaving out archived issues and boards", () => {
    const { db, add, ask, keys } = setup();
    add(3);
    add(1, "OPS");
    ask("ASH-1", 0);
    const answered = ask("ASH-2", 1);
    ask("ASH-3", 2);
    ask("OPS-1", 3);
    db.update(questions).set({ state: "answered" }).where(eq(questions.id, answered.id)).run();
    expect(keys()).toEqual(["ASH-1", "ASH-3", "OPS-1"]);
    expect(keys(questionQueue(db, { board: "OPS" }))).toEqual(["OPS-1"]);
    expect(questionQueue(db, { board: ["ash", "OPS"] }).total).toBe(3);
    archiveIssue(db, person, "ASH-3", t0);
    archiveBoard(db, person, "OPS", t0);
    expect(questionQueue(db)).toMatchObject({ total: 1 });
    expect(codeOf(() => questionQueue(db, { board: "NOPE" }))).toBe("not_found");
  });

  it("lists each question of an issue, oldest first", () => {
    const { add, ask, keys, db } = setup();
    add(1);
    ask("ASH-1", 1, "Second?");
    ask("ASH-1", 0, "First?");
    expect(keys()).toEqual(["ASH-1", "ASH-1"]);
    expect(questionQueue(db).questions.map((q) => q.question.question)).toEqual([
      "First?",
      "Second?",
    ]);
  });

  it("pages 25 at a time with a cursor and returns the total", () => {
    const { db, add, ask } = setup();
    add(30);
    for (let n = 1; n <= 30; n++) ask(`ASH-${n}`, n);
    const first = questionQueue(db);
    expect(first.questions).toHaveLength(25);
    expect(first.total).toBe(30);
    expect(first.nextCursor).not.toBeNull();
    const second = questionQueue(db, { cursor: first.nextCursor as string });
    expect(second).toMatchObject({ total: 30, nextCursor: null });
    const seen = [...first.questions, ...second.questions].map((q) => q.issue.key);
    expect(seen).toEqual(Array.from({ length: 30 }, (_, i) => `ASH-${i + 1}`));
    expect(codeOf(() => questionQueue(db, { cursor: "nope" }))).toBe("validation_failed");
  });
});
