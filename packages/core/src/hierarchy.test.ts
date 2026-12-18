import { describe, expect, it } from "vitest";
import {
  AshlogError,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  getIssueDetail,
  listColumns,
  listIssueActivity,
  moveIssue,
  setParent,
  updateIssue,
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
  const add = (type: "epic" | "story" | "task" | "bug", title: string, board = "ASH") =>
    createIssue(db, person, board, { type, title }, t0).key;
  return { db, add };
}

describe("parent and children", () => {
  it("sets and clears a parent, bumping the child's version", () => {
    const { db, add } = setup();
    const epic = add("epic", "Board view");
    const story = add("story", "Drag cards");
    const set = setParent(db, person, story, { parent: epic });
    expect(set).toMatchObject({ key: story, parentKey: epic, version: 2 });
    expect(getIssue(db, story).parentKey).toBe(epic);
    const cleared = setParent(db, person, story, { parent: null });
    expect(cleared).toMatchObject({ parentKey: null, version: 3 });
    expect(getIssue(db, epic).parentKey).toBeNull();
  });

  it("accepts a sub-issue under an issue that sits under an epic", () => {
    const { db, add } = setup();
    const epic = add("epic", "E");
    const story = add("story", "S");
    const task = add("task", "T");
    setParent(db, person, story, { parent: epic });
    expect(setParent(db, person, task, { parent: story }).parentKey).toBe(story);
  });

  it("refuses a parent for an epic", () => {
    const { db, add } = setup();
    const epic = add("epic", "E");
    const other = add("epic", "F");
    const err = errorOf(() => setParent(db, person, epic, { parent: other }));
    expect(err.code).toBe("hierarchy_invalid");
    expect(err.message).toContain("epic");
  });

  it("refuses anything below a sub-issue", () => {
    const { db, add } = setup();
    const story = add("story", "S");
    const sub = add("task", "T");
    const deeper = add("task", "U");
    setParent(db, person, sub, { parent: story });
    const err = errorOf(() => setParent(db, person, deeper, { parent: sub }));
    expect(err.code).toBe("hierarchy_invalid");
    expect(err.message).toContain("sub-issue");
  });

  it("refuses to make an issue with children a sub-issue", () => {
    const { db, add } = setup();
    const story = add("story", "S");
    const child = add("task", "T");
    const other = add("story", "O");
    setParent(db, person, child, { parent: story });
    const err = errorOf(() => setParent(db, person, story, { parent: other }));
    expect(err.code).toBe("hierarchy_invalid");
    // Under an epic its children stay sub-issues, so that is allowed.
    const epic = add("epic", "E");
    expect(setParent(db, person, story, { parent: epic }).parentKey).toBe(epic);
  });

  it("refuses a parent on another board", () => {
    const { db, add } = setup();
    const epic = add("epic", "E", "GAME");
    const story = add("story", "S");
    const err = errorOf(() => setParent(db, person, story, { parent: epic }));
    expect(err.code).toBe("hierarchy_invalid");
    expect(err.message).toContain("same board");
  });

  it("refuses a parent change that makes an issue its own ancestor, naming the path", () => {
    const { db, add } = setup();
    const story = add("story", "S");
    const task = add("task", "T");
    expect(errorOf(() => setParent(db, person, story, { parent: story })).message).toContain(
      "ASH-1 > ASH-1",
    );
    setParent(db, person, task, { parent: story });
    const err = errorOf(() => setParent(db, person, story, { parent: task }));
    expect(err.code).toBe("parent_cycle");
    expect(err.message).toContain("ASH-1 > ASH-2 > ASH-1");
  });

  it("checks if_version and an unknown parent", () => {
    const { db, add } = setup();
    const epic = add("epic", "E");
    const story = add("story", "S");
    expect(errorOf(() => setParent(db, person, story, { parent: epic, if_version: 9 })).code).toBe(
      "conflict",
    );
    expect(errorOf(() => setParent(db, person, story, { parent: "ASH-99" })).code).toBe(
      "not_found",
    );
  });

  it("refuses changing the ticket type to Epic while the issue has a parent", () => {
    const { db, add } = setup();
    const epic = add("epic", "E");
    const story = add("story", "S");
    setParent(db, person, story, { parent: epic });
    const err = errorOf(() => updateIssue(db, person, story, { type: "epic" }));
    expect(err.code).toBe("hierarchy_invalid");
    setParent(db, person, story, { parent: null });
    expect(updateIssue(db, person, story, { type: "epic" }).type).toBe("epic");
  });

  it("refuses making an epic a plain issue while it has sub-issues below its children", () => {
    const { db, add } = setup();
    const epic = add("epic", "E");
    const story = add("story", "S");
    const task = add("task", "T");
    setParent(db, person, story, { parent: epic });
    setParent(db, person, task, { parent: story });
    expect(errorOf(() => updateIssue(db, person, epic, { type: "story" })).code).toBe(
      "hierarchy_invalid",
    );
  });

  it("records parent changes in activity on both issues", () => {
    const { db, add } = setup();
    const a = add("epic", "A");
    const b = add("epic", "B");
    const story = add("story", "S");
    setParent(db, person, story, { parent: a });
    setParent(db, person, story, { parent: b });
    const own = listIssueActivity(db, story).activity;
    expect(own[0]).toMatchObject({
      action: "issue.parent_changed",
      changes: { parent: { from: a, to: b } },
    });
    expect(listIssueActivity(db, a).activity[0]).toMatchObject({
      action: "issue.child_removed",
      changes: { child: { from: story, to: null } },
    });
    expect(listIssueActivity(db, b).activity[0]).toMatchObject({
      action: "issue.child_added",
      changes: { child: { from: null, to: story } },
    });
  });
});

describe("issue detail and epic progress", () => {
  it("returns an issue's children and no epic progress for a non-epic", () => {
    const { db, add } = setup();
    const story = add("story", "S");
    const task = add("task", "T");
    setParent(db, person, task, { parent: story });
    const detail = getIssueDetail(db, story);
    expect(detail.children.map((c) => c.key)).toEqual([task]);
    expect(detail.epicProgress).toBeNull();
  });

  it("counts an epic's direct children by status category, leaving canceled ones out", () => {
    const { db, add } = setup();
    const columns = listColumns(db, "ASH");
    const id = (category: string) => columns.find((c) => c.category === category)?.id;
    const epic = add("epic", "E");
    const keys = [add("story", "1"), add("story", "2"), add("story", "3"), add("story", "4")];
    for (const key of keys) setParent(db, person, key, { parent: epic });
    const sub = add("task", "sub");
    setParent(db, person, sub, { parent: keys[0] as string });
    moveIssue(db, person, keys[1] as string, { columnId: id("done") });
    moveIssue(db, person, keys[2] as string, { columnId: id("in_progress") });
    moveIssue(db, person, keys[3] as string, { columnId: id("canceled") });
    const detail = getIssueDetail(db, epic);
    expect(detail.children).toHaveLength(4);
    expect(detail.epicProgress).toEqual({
      total: 3,
      done: 1,
      canceled: 1,
      byCategory: { backlog: 1, todo: 0, in_progress: 1, in_review: 0, done: 1 },
    });
  });
});
