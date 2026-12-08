import { describe, expect, it } from "vitest";
import {
  AshlogError,
  addBlocker,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  getIssueDetail,
  listColumns,
  listIssueActivity,
  listIssues,
  moveIssue,
  removeBlocker,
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
  const close = (key: string) => {
    const done = listColumns(db, getIssue(db, key).boardKey).find((c) => c.category === "done");
    moveIssue(db, person, key, { columnId: done?.id });
  };
  return { db, add, close };
}

describe("blocked-by links", () => {
  it("adds and removes a link, across boards, without touching either version", () => {
    const { db, add } = setup();
    const a = add("story", "Ship save files");
    const b = add("task", "Pick a format", "GAME");
    expect(addBlocker(db, person, a, { blocker: b })).toMatchObject({ key: a, blocked: true });
    const detail = getIssueDetail(db, a);
    expect(detail).toMatchObject({ blocked: true, version: 1 });
    expect(detail.blockedBy).toMatchObject([{ key: b, open: true }]);
    expect(getIssueDetail(db, b)).toMatchObject({ blocked: false, version: 1 });
    expect(getIssueDetail(db, b).blocks).toMatchObject([{ key: a, open: true }]);
    // Adding it again changes nothing.
    addBlocker(db, person, a, { blocker: b });
    expect(getIssueDetail(db, a).blockedBy).toHaveLength(1);
    expect(removeBlocker(db, person, a, b)).toMatchObject({ blocked: false });
    expect(getIssueDetail(db, a).blockedBy).toEqual([]);
    expect(getIssueDetail(db, b).blocks).toEqual([]);
  });

  it("refuses removing a link that does not exist", () => {
    const { db, add } = setup();
    const a = add("story", "A");
    const b = add("story", "B");
    expect(errorOf(() => removeBlocker(db, person, a, b)).code).toBe("not_found");
  });

  it("refuses a cycle and names its path", () => {
    const { db, add } = setup();
    const a = add("story", "A");
    const b = add("story", "B");
    const c = add("story", "C", "GAME");
    addBlocker(db, person, a, { blocker: b });
    addBlocker(db, person, b, { blocker: c });
    const err = errorOf(() => addBlocker(db, person, c, { blocker: a }));
    expect(err.code).toBe("link_cycle");
    expect(err.status).toBe(409);
    expect(err.message).toContain("GAME-1 > ASH-1 > ASH-2 > GAME-1");
    expect(errorOf(() => addBlocker(db, person, a, { blocker: a })).code).toBe("link_cycle");
  });

  it("refuses a link between an issue and its ancestor or descendant", () => {
    const { db, add } = setup();
    const epic = add("epic", "E");
    const story = add("story", "S");
    const task = add("task", "T");
    setParent(db, person, story, { parent: epic });
    setParent(db, person, task, { parent: story });
    for (const [x, y] of [
      [task, epic],
      [epic, task],
      [story, task],
    ] as const) {
      const err = errorOf(() => addBlocker(db, person, x, { blocker: y }));
      expect(err.code).toBe("link_invalid");
      expect(err.status).toBe(409);
    }
  });

  it("closing a blocker unblocks its dependants with no write to them", () => {
    const { db, add, close } = setup();
    const a = add("story", "A");
    const b = add("story", "B");
    const c = add("story", "C");
    addBlocker(db, person, a, { blocker: b });
    addBlocker(db, person, a, { blocker: c });
    close(b);
    expect(getIssue(db, a)).toMatchObject({ blocked: true, version: 1 });
    close(c);
    expect(getIssue(db, a)).toMatchObject({ blocked: false, version: 1 });
    expect(getIssueDetail(db, a).blockedBy.map((i) => i.open)).toEqual([false, false]);
  });

  it("the list filters on Blocked", () => {
    const { db, add, close } = setup();
    const a = add("story", "A");
    const b = add("story", "B");
    const c = add("story", "C");
    addBlocker(db, person, a, { blocker: b });
    const keys = (blocked: boolean | "true" | "false") =>
      listIssues(db, "ASH", { blocked }).issues.map((i) => i.key);
    expect(keys(true)).toEqual([a]);
    expect(keys("false").sort()).toEqual([b, c]);
    close(b);
    expect(keys("true")).toEqual([]);
  });

  it("records link changes on both issues", () => {
    const { db, add } = setup();
    const a = add("story", "A");
    const b = add("story", "B", "GAME");
    addBlocker(db, person, a, { blocker: b });
    removeBlocker(db, person, a, b);
    const of = (key: string) =>
      listIssueActivity(db, key).activity.map((e) => [e.action, e.issueKey, e.changes]);
    expect(of(a).slice(0, 2)).toEqual([
      ["issue.blocker_removed", a, { blockedBy: { from: b, to: null } }],
      ["issue.blocker_added", a, { blockedBy: { from: null, to: b } }],
    ]);
    expect(of(b).slice(0, 2)).toEqual([
      ["issue.blocking_removed", b, { blocks: { from: a, to: null } }],
      ["issue.blocking_added", b, { blocks: { from: null, to: a } }],
    ]);
  });
});
