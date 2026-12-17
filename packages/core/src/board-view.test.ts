import { describe, expect, it } from "vitest";
import {
  addBlocker,
  addEpicNote,
  archiveIssue,
  askQuestion,
  claimIssue,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  getBoardView,
  listColumns,
  moveIssue,
  startRun,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  const add = (type: "epic" | "story" | "task" | "bug", title: string, parent?: string) =>
    createIssue(db, person, "ASH", { type, title, parent }).key;
  const columnId = (name: string) => listColumns(db, "ASH").find((c) => c.name === name)?.id ?? 0;
  const move = (key: string, name: string) =>
    moveIssue(db, person, key, { columnId: columnId(name) });
  return { db, add, columnId, move };
}

describe("the Board view", () => {
  it("has one row per epic by rank, No epic last, and cards by rank; sub-issues are not cards", () => {
    const { db, add } = setup();
    const loose = add("bug", "Loose");
    const e1 = add("epic", "First");
    const e2 = add("epic", "Second");
    const a = add("story", "A", e1);
    const b = add("task", "B", e1);
    const sub = add("task", "Sub of A", a);
    const looseSub = add("task", "Sub of loose", loose);
    moveIssue(db, person, e2, { position: "top" });
    moveIssue(db, person, b, { position: "top" });

    const view = getBoardView(db, "ASH");
    expect(view.rows.map((r) => r.epic?.key ?? null)).toEqual([e2, e1, null]);
    expect(view.rows.map((r) => r.cards.map((c) => c.key))).toEqual([[], [b, a], [loose]]);
    const cards = view.rows.flatMap((r) => r.cards.map((c) => c.key));
    expect(cards).not.toContain(sub);
    expect(cards).not.toContain(looseSub);
    expect(view.rows[1]?.cards.find((c) => c.key === a)?.subIssues).toEqual({ done: 0, total: 1 });
  });

  it("counts cards per column and direct children only in progress, leaving canceled out", () => {
    const { db, add, move } = setup();
    const epic = add("epic", "Epic");
    const done = add("story", "Done", epic);
    add("story", "Todo", epic);
    const canceled = add("story", "Canceled", epic);
    const story = add("story", "Has subs", epic);
    move(add("task", "Sub done", story), "Done");
    add("task", "Sub open", story);
    move(done, "Done");
    move(canceled, "Canceled");

    const view = getBoardView(db, "ASH");
    expect(view.rows[0]?.epic?.progress).toEqual({ done: 1, total: 3 });
    expect(view.rows[0]?.cards.find((c) => c.key === story)?.subIssues).toEqual({
      done: 1,
      total: 2,
    });
    const count = (name: string) => view.columns.find((c) => c.name === name)?.count;
    expect(count("Done")).toBe(1);
    expect(count("Canceled")).toBe(1);
    expect(count("Backlog")).toBe(2);
    expect(view.columns.map((c) => c.name)).toEqual(listColumns(db, "ASH").map((c) => c.name));
  });

  it("counts open blocked children, names blockers and shows the latest Update health", () => {
    const { db, add, move } = setup();
    const epic = add("epic", "Epic");
    const x = add("story", "X", epic);
    const y = add("story", "Y", epic);
    const z = add("story", "Z", epic);
    const blocker = add("task", "Blocker");
    addBlocker(db, person, x, { blocker });
    addBlocker(db, person, y, { blocker });
    addBlocker(db, person, z, { blocker });
    move(z, "Done");
    expect(getBoardView(db, "ASH").rows[0]?.epic).toMatchObject({ blocked: 2, health: null });

    addEpicNote(db, person, epic, { kind: "update", body: "Fine.", health: "on_track" });
    addEpicNote(db, person, epic, { kind: "update", body: "Slipping.", health: "at_risk" });
    addEpicNote(db, person, epic, { kind: "learning", title: "T", body: "B" });
    const view = getBoardView(db, "ASH");
    expect(view.rows[0]?.epic?.health).toBe("at_risk");
    expect(view.rows[0]?.cards.find((c) => c.key === x)).toMatchObject({
      blocked: true,
      blockedBy: [blocker],
    });
  });

  it("shows readiness, model tier, open questions and a person's claim", () => {
    const { db, add } = setup();
    const key = add("task", "Task");
    askQuestion(db, person, key, {
      question: "Which way?",
      options: [
        { label: "Left", consequence: "Go left." },
        { label: "Right", consequence: "Go right." },
      ],
      recommended: "Left",
      reason: "Shorter.",
    });
    updateIssue(db, person, key, { modelTier: "frontier" });
    claimIssue(db, person, key);
    expect(getBoardView(db, "ASH").rows[0]?.cards[0]).toMatchObject({
      readiness: "needs_info",
      modelTier: "frontier",
      openQuestions: 1,
      claim: { kind: "person" },
      claimHarness: null,
      claimStale: false,
    });
  });

  it("marks an agent claim stale once its run is quiet past the board's stale time", () => {
    const { db, add, move } = setup();
    const key = add("task", "Agent work");
    move(key, "Todo");
    updateIssue(db, person, key, { readiness: "ready_for_agent" });
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    const agent = { kind: "agent" as const, id: "night-loop" };
    const t0 = new Date("2026-12-16T00:00:00Z");
    const run = startRun(
      db,
      agent,
      { harness: "Claude Code", host: "cloud", sessionLink: "s" },
      t0,
    );
    claimNext(db, { ...agent, runId: run.id }, { boards: ["ASH"] }, t0);

    const card = (at: Date) => getBoardView(db, "ASH", at).rows[0]?.cards[0];
    expect(card(new Date("2026-12-16T00:30:00Z"))).toMatchObject({
      claim: { kind: "agent", id: "night-loop" },
      claimHarness: "Claude Code",
      claimStale: false,
    });
    expect(card(new Date("2026-12-16T01:00:00Z"))?.claimStale).toBe(true);
  });

  it("hides archived issues", () => {
    const { db, add } = setup();
    const epic = add("epic", "Epic");
    archiveIssue(db, person, add("story", "Gone", epic));
    const view = getBoardView(db, "ASH");
    expect(view.rows[0]?.cards).toEqual([]);
    expect(view.rows[0]?.epic?.progress).toEqual({ done: 0, total: 0 });
  });
});
