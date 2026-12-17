import { describe, expect, it } from "vitest";
import {
  addBlocker,
  archiveIssue,
  claimIssue,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssueTree,
  listColumns,
  moveIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  const add = (type: "epic" | "story" | "task" | "bug", title: string, parent?: string) =>
    createIssue(db, person, "ASH", { type, title, parent }).key;
  const move = (key: string, name: string) =>
    moveIssue(db, person, key, {
      columnId: listColumns(db, "ASH").find((c) => c.name === name)?.id ?? 0,
    });
  return { db, add, move };
}

describe("an issue's tree", () => {
  it("lists an epic's children in key order, each with its sub-issues and their progress", () => {
    const { db, add, move } = setup();
    const epic = add("epic", "Epic");
    const story = add("story", "Story", epic);
    const task = add("task", "Task", epic);
    const done = add("task", "Sub done", story);
    const open = add("task", "Sub open", story);
    const canceled = add("task", "Sub canceled", story);
    move(done, "Done");
    move(canceled, "Canceled");

    const tree = getIssueTree(db, epic);
    expect(tree.children.map((c) => c.key)).toEqual([story, task]);
    expect(tree.children[0]).toMatchObject({
      subIssues: { done: 1, total: 2 },
      open: true,
    });
    expect(tree.children[0]?.children.map((c) => [c.key, c.open])).toEqual([
      [done, false],
      [open, true],
      [canceled, false],
    ]);
    expect(tree.children[1]).toMatchObject({ subIssues: { done: 0, total: 0 }, children: [] });
  });

  it("names open blockers and the claim, and hides archived issues", () => {
    const { db, add } = setup();
    const epic = add("epic", "Epic");
    const story = add("story", "Story", epic);
    const blocker = add("bug", "Blocker");
    addBlocker(db, person, story, { blocker });
    claimIssue(db, person, story);
    archiveIssue(db, person, add("task", "Gone", epic));
    archiveIssue(db, person, add("task", "Gone sub", story));

    const tree = getIssueTree(db, epic);
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0]).toMatchObject({
      blocked: true,
      blockedBy: [blocker],
      claim: { kind: "person" },
      claimHarness: null,
      children: [],
    });
  });

  it("refuses an unknown issue", () => {
    const { db } = setup();
    expect(() => getIssueTree(db, "ASH-99")).toThrow(/ASH-99/);
  });
});
