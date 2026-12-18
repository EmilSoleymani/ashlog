import { describe, expect, it } from "vitest";
import {
  AshlogError,
  addColumn,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  listColumns,
  listIssueActivity,
  listIssues,
  moveIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  const columnId = (name: string) => listColumns(db, "ASH").find((c) => c.name === name)?.id ?? 0;
  const add = (title: string, type: "task" | "bug" | "story" = "task") =>
    createIssue(db, person, "ASH", { type, title });
  const keys = (input = {}) => listIssues(db, "ASH", input).issues.map((i) => i.key);
  return { db, columnId, add, keys };
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

describe("listing issues", () => {
  it("lists concise issues column by column, new issues at the bottom of Backlog", () => {
    const { db, columnId, add } = setup();
    add("One");
    add("Two");
    moveIssue(db, person, "ASH-1", { columnId: columnId("In progress") });
    const page = listIssues(db, "ASH");
    expect(page.issues).toEqual([
      expect.objectContaining({ key: "ASH-2", status: "Backlog" }),
      expect.objectContaining({ key: "ASH-1", status: "In progress" }),
    ]);
    expect(Object.keys(page.issues[0] ?? {}).sort()).toEqual(
      ["key", "readiness", "rank", "status", "title", "type"].sort(),
    );
    expect(page.nextCursor).toBeNull();
  });

  it("shows the whole issue with detail: full", () => {
    const { db, add } = setup();
    const issue = add("One");
    expect(listIssues(db, "ASH", { detail: "full" }).issues).toEqual([issue]);
  });

  it("filters by status, status category, type and readiness, alone and combined", () => {
    const { db, columnId, add, keys } = setup();
    add("a");
    add("b", "bug");
    add("c", "bug");
    const review = addColumn(db, person, "ASH", { name: "QA", category: "in_review" });
    moveIssue(db, person, "ASH-2", { columnId: columnId("In review") });
    moveIssue(db, person, "ASH-3", { columnId: review.id });
    expect(keys({ status: columnId("Backlog") })).toEqual(["ASH-1"]);
    expect(keys({ status: String(review.id) })).toEqual(["ASH-3"]);
    expect(keys({ statusCategory: "in_review" })).toEqual(["ASH-2", "ASH-3"]);
    expect(keys({ type: "bug" })).toEqual(["ASH-2", "ASH-3"]);
    expect(keys({ readiness: "needs_triage" })).toEqual(["ASH-1", "ASH-2", "ASH-3"]);
    expect(keys({ readiness: "ready_for_agent" })).toEqual([]);
    expect(keys({ type: "task", statusCategory: "in_review" })).toEqual([]);
    expect(keys({ type: "bug", status: review.id, readiness: "needs_triage" })).toEqual(["ASH-3"]);
  });

  it("pages 25 at a time, and paging is stable while issues are added", () => {
    const { db, add } = setup();
    for (let i = 1; i <= 30; i++) add(`#${i}`);
    const first = listIssues(db, "ASH");
    expect(first.issues).toHaveLength(25);
    add("late");
    moveIssue(db, person, "ASH-31", { position: "top" });
    add("later");
    const second = listIssues(db, "ASH", { cursor: first.nextCursor ?? "" });
    expect(second.issues.map((i) => i.key)).toEqual([
      "ASH-26",
      "ASH-27",
      "ASH-28",
      "ASH-29",
      "ASH-30",
      "ASH-32",
    ]);
    expect(second.nextCursor).toBeNull();
    expect(listIssues(db, "ASH", { limit: 2 }).issues.map((i) => i.key)).toEqual([
      "ASH-31",
      "ASH-1",
    ]);
  });

  it("refuses bad filters and cursors", () => {
    const { db } = setup();
    expect(codeOf(() => listIssues(db, "ASH", { type: "feature" as "bug" }))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => listIssues(db, "ASH", { limit: 500 }))).toBe("validation_failed");
    expect(codeOf(() => listIssues(db, "ASH", { cursor: "nope" }))).toBe("validation_failed");
    expect(codeOf(() => listIssues(db, "NOPE"))).toBe("not_found");
  });
});

describe("moving issues", () => {
  it("moves to a column and a position; rank orders the column, highest first", () => {
    const { db, columnId, add, keys } = setup();
    for (const t of ["a", "b", "c", "d"]) add(t);
    const backlog = { status: columnId("Backlog") };
    expect(keys(backlog)).toEqual(["ASH-1", "ASH-2", "ASH-3", "ASH-4"]);
    moveIssue(db, person, "ASH-4", { position: "top" });
    expect(keys(backlog)).toEqual(["ASH-4", "ASH-1", "ASH-2", "ASH-3"]);
    moveIssue(db, person, "ASH-4", { position: "bottom" });
    expect(keys(backlog)).toEqual(["ASH-1", "ASH-2", "ASH-3", "ASH-4"]);
    moveIssue(db, person, "ASH-1", { position: { after: "ASH-2" } });
    expect(keys(backlog)).toEqual(["ASH-2", "ASH-1", "ASH-3", "ASH-4"]);
    moveIssue(db, person, "ASH-4", { position: { before: "ash-1" } });
    expect(keys(backlog)).toEqual(["ASH-2", "ASH-4", "ASH-1", "ASH-3"]);

    const doing = columnId("In progress");
    moveIssue(db, person, "ASH-3", { columnId: doing });
    moveIssue(db, person, "ASH-2", { columnId: doing, position: { after: "ASH-3" } });
    moveIssue(db, person, "ASH-1", { columnId: doing, position: "bottom" });
    expect(keys({ status: doing })).toEqual(["ASH-3", "ASH-2", "ASH-1"]);
    expect(getIssue(db, "ASH-1")).toMatchObject({
      status: "In progress",
      statusCategory: "in_progress",
    });
  });

  it("survives thousands of moves between the same two neighbours without renumbering", () => {
    const { db, add, keys } = setup();
    for (const t of ["top", "x", "y", "bottom"]) add(t);
    const ranksBefore = [getIssue(db, "ASH-1").rank, getIssue(db, "ASH-4").rank];
    // Each move lands directly below ASH-1, halving the gap every time.
    for (let i = 0; i < 2000; i++) {
      moveIssue(db, person, i % 2 ? "ASH-3" : "ASH-2", { position: { after: "ASH-1" } });
    }
    expect(keys()).toEqual(["ASH-1", "ASH-3", "ASH-2", "ASH-4"]);
    expect([getIssue(db, "ASH-1").rank, getIssue(db, "ASH-4").rank]).toEqual(ranksBefore);
    // Each move adds about one bit: keys grow slowly and nothing else changes.
    expect(getIssue(db, "ASH-2").rank.length).toBeLessThan(500);
  });

  it("records moves in activity and bumps the version", () => {
    const { db, columnId, add } = setup();
    const before = add("a");
    add("b");
    const moved = moveIssue(db, person, "ASH-1", { columnId: columnId("Done"), if_version: 1 });
    expect(moved.version).toBe(2);
    const [entry] = listIssueActivity(db, "ASH-1").activity;
    expect(entry).toMatchObject({
      action: "issue.moved",
      actor: person,
      changes: {
        columnId: { from: before.columnId, to: columnId("Done") },
        status: { from: "Backlog", to: "Done" },
      },
    });
    moveIssue(db, person, "ASH-1", { columnId: columnId("Backlog"), position: { after: "ASH-2" } });
    const [back] = listIssueActivity(db, "ASH-1").activity;
    expect(back?.changes.rank).toEqual({ from: moved.rank, to: getIssue(db, "ASH-1").rank });
  });

  it("refuses a stale version, another board's column and a bad anchor", () => {
    const { db, columnId, add } = setup();
    add("a");
    add("b");
    createBoard(db, person, { key: "KIN", name: "Kindling" });
    const kinTodo = listColumns(db, "KIN")[1]?.id;
    expect(codeOf(() => moveIssue(db, person, "ASH-1", { position: "top", if_version: 9 }))).toBe(
      "conflict",
    );
    expect(codeOf(() => moveIssue(db, person, "ASH-1", { columnId: kinTodo }))).toBe("not_found");
    expect(codeOf(() => moveIssue(db, person, "ASH-1", { position: { after: "ASH-1" } }))).toBe(
      "validation_failed",
    );
    expect(
      codeOf(() =>
        moveIssue(db, person, "ASH-1", {
          columnId: columnId("Done"),
          position: { after: "ASH-2" },
        }),
      ),
    ).toBe("validation_failed");
    expect(codeOf(() => moveIssue(db, person, "ASH-1", { position: "middle" as "top" }))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => moveIssue(db, person, "ASH-1", { position: { after: "ASH-9" } }))).toBe(
      "not_found",
    );
  });
});
