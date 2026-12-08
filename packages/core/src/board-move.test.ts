import { describe, expect, it } from "vitest";
import {
  AshlogError,
  addBlocker,
  addColumn,
  createBoard,
  createIssue,
  createLabel,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  getIssueDetail,
  LABEL_COLORS,
  labelIssue,
  listBoardActivity,
  listColumns,
  listIssues,
  listLabels,
  moveIssue,
  moveToBoard,
  removeColumn,
  setParent,
} from "./index.ts";

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");

function errorOf(fn: () => unknown): AshlogError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  createBoard(db, person, { key: "GAME", name: "Game" }, t0);
  const add = (type: "epic" | "story" | "task", title: string, board = "ASH") =>
    createIssue(db, person, board, { type, title }, t0).key;
  return { db, add };
}

describe("moving an issue to another board", () => {
  it("moves an issue and its descendants, each with a new key on the target board", () => {
    const { db, add } = setup();
    add("task", "GAME-1 already taken", "GAME");
    const epic = add("epic", "Epic");
    const story = add("story", "Story");
    const task = add("task", "Task");
    const other = add("task", "Stays");
    setParent(db, person, story, { parent: epic });
    setParent(db, person, task, { parent: story });

    const moved = moveToBoard(db, person, epic, { board: "game" });
    expect(moved).toMatchObject({ key: "GAME-2", boardKey: "GAME", version: 2 });
    expect(getIssue(db, moved.id).key).toBe("GAME-2");
    const detail = getIssueDetail(db, "GAME-2");
    expect(detail.children.map((c) => c.key)).toEqual(["GAME-3"]);
    expect(getIssue(db, "GAME-4").parentKey).toBe("GAME-3");
    expect(getIssue(db, other).key).toBe("ASH-4");
    // The old board's numbers are never reused.
    expect(createIssue(db, person, "ASH", { type: "task", title: "Next" }).key).toBe("ASH-5");
  });

  it("finds a moved issue by every old key, including after a second move", () => {
    const { db, add } = setup();
    createBoard(db, person, { key: "TOOL", name: "Tools" }, t0);
    const epic = add("epic", "Epic");
    const story = add("story", "Story");
    setParent(db, person, story, { parent: epic });
    moveToBoard(db, person, epic, { board: "GAME" });
    moveToBoard(db, person, "GAME-1", { board: "TOOL" });
    for (const key of ["ash-1", "ASH-1", "GAME-1", "TOOL-1"]) {
      expect(getIssue(db, key).key).toBe("TOOL-1");
    }
    expect(getIssue(db, "ASH-2").key).toBe("TOOL-2");
    // Old keys work for writes too.
    expect(moveIssue(db, person, "ASH-2", { position: "top" }).key).toBe("TOOL-2");
  });

  it("refuses to move a child without its parent", () => {
    const { db, add } = setup();
    const epic = add("epic", "Epic");
    const story = add("story", "Story");
    setParent(db, person, story, { parent: epic });
    const err = errorOf(() => moveToBoard(db, person, story, { board: "GAME" }));
    expect(err.code).toBe("hierarchy_invalid");
    expect(err.message).toContain(epic);
    expect(getIssue(db, story).boardKey).toBe("ASH");
  });

  it("puts each issue in the target's first column of the same status category", () => {
    const { db, add } = setup();
    const ash = listColumns(db, "ASH");
    const doing = ash.find((c) => c.category === "in_progress");
    const extra = addColumn(db, person, "GAME", {
      name: "Coding",
      category: "in_progress",
      position: 0,
    });
    const key = add("task", "Task");
    moveIssue(db, person, key, { columnId: doing?.id });
    const moved = moveToBoard(db, person, key, { board: "GAME" });
    expect(moved).toMatchObject({ columnId: extra.id, status: "Coding" });
    expect(moved.statusCategory).toBe("in_progress");
  });

  it("refuses when the target has no column in an issue's category", () => {
    const { db, add } = setup();
    const review = listColumns(db, "GAME").find((c) => c.category === "in_review");
    removeColumn(db, person, "GAME", review?.id ?? 0);
    const key = add("task", "Task");
    const ashReview = listColumns(db, "ASH").find((c) => c.category === "in_review");
    moveIssue(db, person, key, { columnId: ashReview?.id });
    const err = errorOf(() => moveToBoard(db, person, key, { board: "GAME" }));
    expect(err.code).toBe("column_category_required");
    expect(getIssue(db, key).boardKey).toBe("ASH");
  });

  it("keeps blocked-by links", () => {
    const { db, add } = setup();
    const a = add("task", "A");
    const b = add("task", "B");
    const c = add("task", "C");
    addBlocker(db, person, a, { blocker: b });
    addBlocker(db, person, c, { blocker: a });
    moveToBoard(db, person, a, { board: "GAME" });
    const detail = getIssueDetail(db, "GAME-1");
    expect(detail.blocked).toBe(true);
    expect(detail.blockedBy.map((i) => i.key)).toEqual([b]);
    expect(detail.blocks.map((i) => i.key)).toEqual([c]);
  });

  it("carries labels over by name, creating any the target board lacks", () => {
    const { db, add } = setup();
    createLabel(db, person, "ASH", { name: "art", color: "red" });
    createLabel(db, person, "ASH", { name: "audio", color: "blue" });
    createLabel(db, person, "GAME", { name: "Art", color: "green" });
    const key = add("task", "Task");
    labelIssue(db, person, key, { label: "art" });
    labelIssue(db, person, key, { label: "audio" });
    const moved = moveToBoard(db, person, key, { board: "GAME" });
    expect(moved.labels).toEqual(["Art", "audio"]);
    expect(listLabels(db, "GAME").map((l) => [l.name, l.color])).toEqual([
      ["Art", LABEL_COLORS.green],
      ["audio", LABEL_COLORS.blue],
    ]);
    expect(listIssues(db, "GAME", { label: ["audio"] }).issues).toHaveLength(1);
  });

  it("records the move in activity on both boards", () => {
    const { db, add } = setup();
    const key = add("task", "Task");
    moveToBoard(db, person, key, { board: "GAME" });
    const change = { board: { from: "ASH", to: "GAME" }, key: { from: key, to: "GAME-1" } };
    expect(listBoardActivity(db, "ASH").activity[0]).toMatchObject({
      action: "issue.moved_out",
      issueKey: "GAME-1",
      changes: change,
    });
    expect(listBoardActivity(db, "GAME").activity[0]).toMatchObject({
      action: "issue.moved_in",
      issueKey: "GAME-1",
      changes: change,
    });
  });

  it("changes nothing on its own board, and checks if_version and the target board", () => {
    const { db, add } = setup();
    const key = add("task", "Task");
    expect(moveToBoard(db, person, key, { board: "ash" })).toMatchObject({ key, version: 1 });
    expect(errorOf(() => moveToBoard(db, person, key, { board: "NOPE" })).code).toBe("not_found");
    const stale = errorOf(() => moveToBoard(db, person, key, { board: "GAME", if_version: 7 }));
    expect(stale.code).toBe("conflict");
    expect(errorOf(() => moveToBoard(db, person, key, { board: "" })).code).toBe(
      "validation_failed",
    );
  });
});
