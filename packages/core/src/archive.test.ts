import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  addBlocker,
  archiveBoard,
  archiveIssue,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getBoard,
  getIssue,
  getIssueDetail,
  listBoardActivity,
  listBoards,
  listColumns,
  listIssueActivity,
  listIssues,
  moveIssue,
  restoreBoard,
  restoreIssue,
  setParent,
} from "./index.ts";

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  createBoard(db, person, { key: "GAME", name: "Game" }, t0);
  const add = (type: "epic" | "story" | "task", title: string, board = "ASH") =>
    createIssue(db, person, board, { type, title }, t0).key;
  const keys = (board = "ASH", includeArchived?: boolean) =>
    listIssues(db, board, { includeArchived }).issues.map((i) => i.key);
  return { db, add, keys };
}

describe("archiving issues", () => {
  it("hides an archived issue from lists, keeps it by key, and restores it", () => {
    const { db, add, keys } = setup();
    add("task", "One");
    add("task", "Two");
    const archived = archiveIssue(db, person, "ASH-1", t1);
    expect(archived).toMatchObject({ archivedAt: t1.toISOString(), version: 2 });
    expect(keys()).toEqual(["ASH-2"]);
    expect(keys("ASH", true)).toEqual(["ASH-1", "ASH-2"]);
    expect(getIssue(db, "ASH-1").archivedAt).toBe(t1.toISOString());

    const restored = restoreIssue(db, person, "ash-1", t1);
    expect(restored).toMatchObject({ archivedAt: null, version: 3 });
    expect(keys()).toEqual(["ASH-1", "ASH-2"]);
  });

  it("does not archive the issue's children, and keeps its parent", () => {
    const { db, add, keys } = setup();
    add("epic", "Epic");
    add("story", "Story");
    setParent(db, person, "ASH-2", { parent: "ASH-1" });
    archiveIssue(db, person, "ASH-1");
    expect(getIssue(db, "ASH-2").archivedAt).toBeNull();
    expect(keys()).toEqual(["ASH-2"]);
    expect(getIssue(db, "ASH-2").parentKey).toBe("ASH-1");
    expect(getIssueDetail(db, "ASH-1").children.map((c) => c.key)).toEqual(["ASH-2"]);
    archiveIssue(db, person, "ASH-2");
    expect(getIssue(db, "ASH-2").parentKey).toBe("ASH-1");
  });

  it("keeps blocked-by links; an archived blocker counts as open until it is closed", () => {
    const { db, add } = setup();
    add("task", "Blocked");
    add("task", "Blocker");
    addBlocker(db, person, "ASH-1", { blocker: "ASH-2" });
    archiveIssue(db, person, "ASH-2");
    expect(getIssue(db, "ASH-1").blocked).toBe(true);
    expect(getIssueDetail(db, "ASH-1").blockedBy.map((b) => b.key)).toEqual(["ASH-2"]);
    expect(listIssues(db, "ASH", { blocked: true }).issues.map((i) => i.key)).toEqual(["ASH-1"]);
    const done = listColumns(db, "ASH").find((c) => c.category === "done");
    moveIssue(db, person, "ASH-2", { columnId: done?.id });
    expect(getIssue(db, "ASH-1").blocked).toBe(false);
    archiveIssue(db, person, "ASH-1");
    expect(getIssueDetail(db, "ASH-2").blocks.map((b) => b.key)).toEqual(["ASH-1"]);
  });

  it("records archive and restore in activity, and a repeat changes nothing", () => {
    const { db, add } = setup();
    add("task", "One");
    archiveIssue(db, person, "ASH-1", t1);
    const again = archiveIssue(db, person, "ASH-1");
    expect(again.version).toBe(2);
    restoreIssue(db, person, "ASH-1", t1);
    restoreIssue(db, person, "ASH-1");
    const entries = listIssueActivity(db, "ASH-1").activity;
    expect(entries.map((a) => a.action)).toEqual([
      "issue.restored",
      "issue.archived",
      "issue.created",
    ]);
    expect(entries[1]).toMatchObject({
      issueKey: "ASH-1",
      changes: { archivedAt: { from: null, to: t1.toISOString() } },
      actor: person,
    });
  });
});

describe("archiving boards", () => {
  it("hides the board and its issues from lists, but finds both by key", () => {
    const { db, add, keys } = setup();
    add("task", "One");
    add("task", "Two");
    archiveIssue(db, person, "ASH-2");
    const board = archiveBoard(db, person, "ash", t1);
    expect(board).toMatchObject({ key: "ASH", archivedAt: t1.toISOString() });
    expect(listBoards(db).map((b) => b.key)).toEqual(["GAME"]);
    expect(listBoards(db, { includeArchived: true }).map((b) => b.key)).toEqual(["ASH", "GAME"]);
    expect(getBoard(db, "ASH").archivedAt).toBe(t1.toISOString());
    expect(keys()).toEqual([]);
    expect(keys("ASH", true)).toEqual(["ASH-1", "ASH-2"]);
    expect(getIssue(db, "ASH-1").title).toBe("One");
    // The issues keep their own state: only the board was archived.
    expect(getIssue(db, "ASH-1").archivedAt).toBeNull();
  });

  it("restores the board; issues archived on their own stay archived", () => {
    const { db, add, keys } = setup();
    add("task", "One");
    add("task", "Two");
    archiveIssue(db, person, "ASH-2");
    archiveBoard(db, person, "ASH");
    expect(restoreBoard(db, person, "ASH").archivedAt).toBeNull();
    expect(listBoards(db).map((b) => b.key)).toEqual(["ASH", "GAME"]);
    expect(keys()).toEqual(["ASH-1"]);
  });

  it("keeps links to issues on an archived board", () => {
    const { db, add } = setup();
    add("task", "Here");
    add("task", "There", "GAME");
    addBlocker(db, person, "ASH-1", { blocker: "GAME-1" });
    archiveBoard(db, person, "GAME");
    expect(getIssue(db, "ASH-1").blocked).toBe(true);
  });

  it("records archive and restore in the board's activity", () => {
    const { db } = setup();
    archiveBoard(db, person, "ASH", t1);
    archiveBoard(db, person, "ASH");
    restoreBoard(db, person, "ASH", t1);
    const entries = listBoardActivity(db, "ASH").activity;
    expect(entries.map((a) => a.action)).toEqual([
      "board.restored",
      "board.archived",
      "board.created",
    ]);
    expect(entries[0]?.changes).toEqual({ archivedAt: { from: t1.toISOString(), to: null } });
  });
});

describe("no hard delete", () => {
  it("the database refuses to delete an issue or a board", () => {
    const { db, add } = setup();
    add("task", "One");
    expect(() => db.$client.exec("DELETE FROM issues")).toThrow(/never deleted/);
    expect(() => db.$client.exec("DELETE FROM boards")).toThrow(/never deleted/);
    expect(getIssue(db, "ASH-1").title).toBe("One");
  });

  it("no core function deletes an issue, board, comment or activity row", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    const sources = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    expect(sources.length).toBeGreaterThan(5);
    for (const file of sources) {
      const text = readFileSync(`${dir}/${file}`, "utf8");
      expect(text, file).not.toMatch(/\.delete\(\s*(issues|boards|comments|activity)\s*\)/);
      expect(text, file).not.toMatch(/DELETE\s+FROM\s+[`"']?(issues|boards|comments|activity)\b/i);
    }
  });
});
