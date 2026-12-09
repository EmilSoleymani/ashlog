import { describe, expect, it } from "vitest";
import {
  AshlogError,
  archiveBoard,
  archiveIssue,
  createBoard,
  createIssue,
  createLabel,
  createTestDatabase,
  DEFAULT_PERSON,
  ftsQuery,
  labelIssue,
  moveToBoard,
  type SearchIssuesInput,
  searchIssues,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createBoard(db, person, { key: "GAME", name: "Game" });
  const add = (board: string, title: string, description = "") =>
    createIssue(db, person, board, { type: "task", title, description });
  const keys = (input: SearchIssuesInput) => searchIssues(db, input).issues.map((i) => i.key);
  return { db, add, keys };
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

describe("searching issues", () => {
  it("finds words in titles and descriptions across boards, ranked by relevance", () => {
    const { add, keys } = setup();
    add("ASH", "Fix the lantern shader", "The fog looks wrong");
    add("GAME", "Camera work", "Lantern light should flicker");
    add("GAME", "Lantern lantern", "lantern");
    add("ASH", "Unrelated");
    // Title words weigh more than description words; more hits rank higher.
    expect(keys({ q: "lantern" })).toEqual(["GAME-2", "ASH-1", "GAME-1"]);
    expect(keys({ q: "fog" })).toEqual(["ASH-1"]);
    expect(keys({ q: "nothing-here" })).toEqual([]);
  });

  it("needs every word, matches word starts, and ignores case, accents and FTS syntax", () => {
    const { add, keys } = setup();
    add("ASH", "Café menu crash", "On startup");
    add("ASH", "Menu layout");
    expect(keys({ q: "menu crash" })).toEqual(["ASH-1"]);
    expect(keys({ q: "CAFE" })).toEqual(["ASH-1"]);
    expect(keys({ q: "start" })).toEqual(["ASH-1"]);
    expect(keys({ q: 'menu"*(' }).sort()).toEqual(["ASH-1", "ASH-2"]);
    expect(ftsQuery('a"b c')).toBe('"a"* "b"* "c"*');
    expect(ftsQuery("--")).toBeUndefined();
  });

  it("keeps the index in step with title and description edits", () => {
    const { db, add, keys } = setup();
    add("ASH", "Old words");
    updateIssue(db, person, "ASH-1", { title: "New title", description: "fresh text" });
    expect(keys({ q: "old" })).toEqual([]);
    expect(keys({ q: "fresh" })).toEqual(["ASH-1"]);
  });

  it("puts the issue an exact key or old key names first", () => {
    const { db, add, keys } = setup();
    add("ASH", "First");
    add("ASH", "Mentions ash-1 in its title");
    expect(keys({ q: "ash-1" })).toEqual(["ASH-1", "ASH-2"]);
    moveToBoard(db, person, "ASH-1", { board: "GAME" });
    expect(keys({ q: "ASH-1" })).toEqual(["GAME-1", "ASH-2"]);
    // A key no issue has is just words.
    expect(keys({ q: "ASH-9" })).toEqual([]);
  });

  it("takes the list filters and a set of boards", () => {
    const { db, add, keys } = setup();
    add("ASH", "Bug in save");
    add("GAME", "Save slots");
    add("GAME", "Save icon");
    updateIssue(db, person, "GAME-2", { readiness: "ready_for_agent" });
    createLabel(db, person, "GAME", { name: "ui" });
    createLabel(db, person, "ASH", { name: "UI" });
    labelIssue(db, person, "GAME-2", { label: "ui" });
    labelIssue(db, person, "ASH-1", { label: "ui" });
    expect(keys({ q: "save", board: "GAME" }).sort()).toEqual(["GAME-1", "GAME-2"]);
    expect(keys({ q: "save", board: ["ash", "GAME"] })).toHaveLength(3);
    expect(keys({ q: "save", readiness: "ready_for_agent" })).toEqual(["GAME-2"]);
    expect(keys({ q: "save", label: "UI" }).sort()).toEqual(["ASH-1", "GAME-2"]);
    expect(keys({ q: "save", label: "ui", board: "GAME" })).toEqual(["GAME-2"]);
    expect(codeOf(() => keys({ q: "save", label: "nope" }))).toBe("validation_failed");
    expect(codeOf(() => keys({ q: "save", board: "NOPE" }))).toBe("not_found");
  });

  it("leaves out archived issues and boards unless asked", () => {
    const { db, add, keys } = setup();
    add("ASH", "Torch one");
    add("ASH", "Torch two");
    add("GAME", "Torch three");
    archiveIssue(db, person, "ASH-2");
    archiveBoard(db, person, "GAME");
    expect(keys({ q: "torch" })).toEqual(["ASH-1"]);
    expect(keys({ q: "torch", board: "GAME" })).toEqual([]);
    expect(keys({ q: "torch", includeArchived: true }).sort()).toEqual([
      "ASH-1",
      "ASH-2",
      "GAME-1",
    ]);
  });

  it("pages with a cursor and shows concise or full issues", () => {
    const { db, add } = setup();
    for (let i = 1; i <= 5; i++) add("ASH", `Ember ${i}`, "ember ".repeat(i));
    const first = searchIssues(db, { q: "ember", limit: 2 });
    expect(first.issues).toHaveLength(2);
    expect(Object.keys(first.issues[0] ?? {}).sort()).toEqual(
      ["key", "readiness", "rank", "status", "title", "type"].sort(),
    );
    const seen = first.issues.map((i) => i.key);
    let cursor = first.nextCursor;
    while (cursor) {
      const page = searchIssues(db, { q: "ember", limit: 2, cursor, detail: "full" });
      expect(page.issues[0]).toHaveProperty("description");
      seen.push(...page.issues.map((i) => i.key));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(searchIssues(db, { q: "ember" }).issues.map((i) => i.key));
    expect(new Set(seen).size).toBe(5);
    expect(codeOf(() => searchIssues(db, { q: "ember", cursor: "bad" }))).toBe("validation_failed");
    expect(codeOf(() => searchIssues(db, { q: "  " }))).toBe("validation_failed");
  });
});
