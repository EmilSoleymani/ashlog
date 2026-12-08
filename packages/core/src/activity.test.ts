import { describe, expect, it } from "vitest";
import {
  ACTIVITY_PAGE_SIZE,
  type Actor,
  AshlogError,
  addColumn,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  listBoardActivity,
  listBoards,
  listIssueActivity,
  removeColumn,
  updateBoard,
  updateColumn,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");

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
  return db;
}

const activityCount = (db: ReturnType<typeof setup>) =>
  (db.$client.prepare("SELECT count(*) AS n FROM activity").get() as { n: number }).n;

describe("actors", () => {
  it("the default actor is the default owner as a person", () => {
    expect(DEFAULT_PERSON).toEqual({ kind: "person", id: "default" });
  });

  it("every write refuses to run without an actor, and changes nothing", () => {
    const db = setup();
    createIssue(db, person, "ASH", { type: "task", title: "T" });
    const column = addColumn(db, person, "ASH", { name: "QA", category: "in_review" });
    const before = activityCount(db);
    for (const actor of [undefined, null, {}, { kind: "robot", id: "x" }, { kind: "person" }]) {
      const a = actor as unknown as Actor;
      const writes = [
        () => createBoard(db, a, { key: "KIN", name: "Kindling" }),
        () => updateBoard(db, a, "ASH", { name: "Renamed" }),
        () => addColumn(db, a, "ASH", { name: "X", category: "todo" }),
        () => updateColumn(db, a, "ASH", column.id, { name: "Y" }),
        () => removeColumn(db, a, "ASH", column.id),
        () => createIssue(db, a, "ASH", { type: "task", title: "U" }),
        () => updateIssue(db, a, "ASH-1", { title: "V" }),
      ];
      for (const write of writes) expect(codeOf(write)).toBe("internal");
    }
    expect(listBoards(db).map((b) => [b.key, b.name])).toEqual([["ASH", "Ashlog"]]);
    expect(activityCount(db)).toBe(before);
  });
});

describe("activity", () => {
  it("records board, column and issue changes with the actor and changed fields", () => {
    const db = setup();
    updateBoard(db, person, "ASH", { name: "Ashlog v1" }, t1);
    const qa = addColumn(db, person, "ASH", { name: "QA", category: "in_review" }, t1);
    updateColumn(db, person, "ASH", qa.id, { name: "Testing" }, t1);
    removeColumn(db, person, "ASH", qa.id, t1);
    const issue = createIssue(db, person, "ASH", { type: "task", title: "One" }, t1);
    updateIssue(db, person, "ASH-1", { title: "Two", type: "bug" }, t1);

    const { activity } = listBoardActivity(db, "ash");
    expect(activity.map((a) => a.action)).toEqual([
      "issue.updated",
      "issue.created",
      "column.removed",
      "column.updated",
      "column.added",
      "board.updated",
      "board.created",
    ]);
    for (const a of activity) expect(a.actor).toEqual(person);
    expect(activity.at(-1)).toMatchObject({
      issueKey: null,
      columnId: null,
      changes: { key: { from: null, to: "ASH" }, name: { from: null, to: "Ashlog" } },
      createdAt: t0.toISOString(),
    });
    expect(activity[5]?.changes).toEqual({ name: { from: "Ashlog", to: "Ashlog v1" } });
    expect(activity[4]).toMatchObject({
      columnId: qa.id,
      changes: {
        name: { from: null, to: "QA" },
        category: { from: null, to: "in_review" },
        position: { from: null, to: 6 },
      },
    });
    expect(activity[3]?.changes).toEqual({ name: { from: "QA", to: "Testing" } });
    expect(activity[2]?.changes).toEqual({
      name: { from: "Testing", to: null },
      category: { from: "in_review", to: null },
    });
    expect(activity[1]).toMatchObject({
      issueKey: "ASH-1",
      changes: {
        type: { from: null, to: "task" },
        title: { from: null, to: "One" },
        readiness: { from: null, to: "needs_triage" },
        columnId: { from: null, to: issue.columnId },
      },
    });
    expect(activity[0]).toMatchObject({
      issueKey: "ASH-1",
      createdAt: t1.toISOString(),
      changes: { type: { from: "task", to: "bug" }, title: { from: "One", to: "Two" } },
    });
  });

  it("records nothing for a change that changes nothing", () => {
    const db = setup();
    createIssue(db, person, "ASH", { type: "task", title: "Same" });
    const before = activityCount(db);
    updateBoard(db, person, "ASH", { name: "Ashlog" });
    updateIssue(db, person, "ASH-1", { title: "Same" });
    expect(activityCount(db)).toBe(before);
  });

  it("lists an issue's own activity only, by key or id", () => {
    const db = setup();
    const one = createIssue(db, person, "ASH", { type: "task", title: "One" });
    createIssue(db, person, "ASH", { type: "task", title: "Two" });
    updateIssue(db, person, "ASH-1", { title: "One!" });
    const actions = listIssueActivity(db, "ash-1").activity.map((a) => a.action);
    expect(actions).toEqual(["issue.updated", "issue.created"]);
    expect(listIssueActivity(db, one.id)).toEqual(listIssueActivity(db, "ASH-1"));
    expect(codeOf(() => listIssueActivity(db, "ASH-9"))).toBe("not_found");
    expect(codeOf(() => listBoardActivity(db, "NOPE"))).toBe("not_found");
  });

  it("pages newest first, 25 at a time, with a cursor", () => {
    const db = setup();
    createIssue(db, person, "ASH", { type: "task", title: "t0" });
    for (let i = 1; i <= 30; i++) updateIssue(db, person, "ASH-1", { title: `t${i}` });
    const first = listIssueActivity(db, "ASH-1");
    expect(first.activity).toHaveLength(ACTIVITY_PAGE_SIZE);
    expect(first.activity[0]?.changes.title?.to).toBe("t30");
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = listIssueActivity(db, "ASH-1", first.nextCursor ?? undefined);
    expect(second.activity.map((a) => a.changes.title?.to)).toEqual([
      "t5",
      "t4",
      "t3",
      "t2",
      "t1",
      "t0",
    ]);
    expect(second.nextCursor).toBeNull();
    for (const bad of ["0", "-1", "abc", "1.5"]) {
      expect(codeOf(() => listIssueActivity(db, "ASH-1", bad))).toBe("validation_failed");
    }
  });

  it("is append-only: the database refuses to change or delete it", () => {
    const db = setup();
    expect(() => db.$client.exec("UPDATE activity SET actor_id = 'x'")).toThrow(/append-only/);
    expect(() => db.$client.exec("DELETE FROM activity")).toThrow(/append-only/);
    expect(activityCount(db)).toBe(1);
  });
});
