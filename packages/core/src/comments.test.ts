import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  addComment,
  COMMENT_PAGE_SIZE,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  editComment,
  getIssue,
  listComments,
  listIssueActivity,
} from "./index.ts";

const person = DEFAULT_PERSON;
const other: Actor = { kind: "person", id: "someone-else" };
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");
const t2 = new Date("2026-12-08T12:00:00Z");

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
  createIssue(db, person, "ASH", { type: "task", title: "One" }, t0);
  createIssue(db, person, "ASH", { type: "task", title: "Two" }, t0);
  return db;
}

describe("comments", () => {
  it("adds a Markdown comment with its actor and time, by issue key or id", () => {
    const db = setup();
    const comment = addComment(db, person, "ash-1", { body: "**Looks** good\n" }, t1);
    expect(comment).toEqual({
      id: expect.any(Number),
      issueKey: "ASH-1",
      body: "**Looks** good\n",
      actor: person,
      sessionLink: null,
      createdAt: t1.toISOString(),
      editedAt: null,
    });
    const byId = addComment(db, other, getIssue(db, "ASH-2").id, { body: "hi" });
    expect(byId).toMatchObject({ issueKey: "ASH-2", actor: other });
  });

  it("refuses an empty body, a too-long body and an unknown issue", () => {
    const db = setup();
    expect(codeOf(() => addComment(db, person, "ASH-1", { body: "  \n " }))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => addComment(db, person, "ASH-1", { body: "x".repeat(65_537) }))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => addComment(db, person, "ASH-9", { body: "hi" }))).toBe("not_found");
  });

  it("does not change the issue itself", () => {
    const db = setup();
    const before = getIssue(db, "ASH-1");
    addComment(db, person, "ASH-1", { body: "hi" }, t1);
    expect(getIssue(db, "ASH-1")).toEqual(before);
  });

  it("lists an issue's comments oldest first, in cursor pages of 25", () => {
    const db = setup();
    for (let i = 1; i <= COMMENT_PAGE_SIZE + 2; i++) {
      addComment(db, person, "ASH-1", { body: `c${i}` });
    }
    addComment(db, person, "ASH-2", { body: "elsewhere" });
    const first = listComments(db, "ASH-1");
    expect(COMMENT_PAGE_SIZE).toBe(25);
    expect(first.comments).toHaveLength(25);
    expect(first.comments[0]?.body).toBe("c1");
    expect(first.comments[24]?.body).toBe("c25");
    expect(first.nextCursor).not.toBeNull();
    const second = listComments(db, "ASH-1", first.nextCursor ?? undefined);
    expect(second.comments.map((c) => c.body)).toEqual(["c26", "c27"]);
    expect(second.nextCursor).toBeNull();
    expect(listComments(db, "ASH-2").comments.map((c) => c.body)).toEqual(["elsewhere"]);
    expect(codeOf(() => listComments(db, "ASH-1", "abc"))).toBe("validation_failed");
    expect(codeOf(() => listComments(db, "ASH-9"))).toBe("not_found");
  });

  it("lets the author edit a comment and keeps an edited-at time", () => {
    const db = setup();
    const { id } = addComment(db, person, "ASH-1", { body: "draft" }, t1);
    const edited = editComment(db, person, "ASH-1", id, { body: "final" }, t2);
    expect(edited).toMatchObject({
      id,
      body: "final",
      createdAt: t1.toISOString(),
      editedAt: t2.toISOString(),
    });
    expect(listComments(db, "ASH-1").comments[0]).toEqual(edited);
  });

  it("refuses an edit by anyone but the author", () => {
    const db = setup();
    const { id } = addComment(db, person, "ASH-1", { body: "mine" });
    expect(codeOf(() => editComment(db, other, "ASH-1", id, { body: "theirs" }))).toBe(
      "comment_not_author",
    );
    expect(listComments(db, "ASH-1").comments[0]?.body).toBe("mine");
  });

  it("refuses an edit of a comment that is not on the named issue", () => {
    const db = setup();
    const { id } = addComment(db, person, "ASH-1", { body: "on one" });
    expect(codeOf(() => editComment(db, person, "ASH-2", id, { body: "x" }))).toBe("not_found");
    expect(codeOf(() => editComment(db, person, "ASH-1", 999, { body: "x" }))).toBe("not_found");
    expect(codeOf(() => editComment(db, person, "ASH-1", id, { body: "" }))).toBe(
      "validation_failed",
    );
  });

  it("an edit to the same body changes nothing", () => {
    const db = setup();
    const comment = addComment(db, person, "ASH-1", { body: "same" }, t1);
    expect(editComment(db, person, "ASH-1", comment.id, { body: "same" }, t2)).toEqual(comment);
    expect(listIssueActivity(db, "ASH-1").activity[0]?.action).toBe("comment.added");
  });

  it("records adds and edits in the issue's activity", () => {
    const db = setup();
    const { id } = addComment(db, person, "ASH-1", { body: "draft" }, t1);
    editComment(db, person, "ASH-1", id, { body: "final" }, t2);
    const [edit, add] = listIssueActivity(db, "ASH-1").activity;
    expect(add).toMatchObject({
      action: "comment.added",
      issueKey: "ASH-1",
      commentId: id,
      changes: { body: { from: null, to: "draft" } },
      actor: person,
      createdAt: t1.toISOString(),
    });
    expect(edit).toMatchObject({
      action: "comment.edited",
      commentId: id,
      changes: { body: { from: "draft", to: "final" } },
      createdAt: t2.toISOString(),
    });
  });
});
