import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { issues } from "./db/schema.ts";
import {
  AshlogError,
  addColumn,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  listColumns,
  openDatabase,
  removeColumn,
  TICKET_TYPES,
  updateColumn,
  updateIssue,
} from "./index.ts";

function errorOf(fn: () => unknown): AshlogError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  return db;
}

describe("issues", () => {
  it("creates an issue with a key, at Needs triage, in the first Backlog column", () => {
    const db = setup();
    const backlog = listColumns(db, "ASH").find((c) => c.category === "backlog");
    const issue = createIssue(
      db,
      person,
      "ash",
      { type: "story", title: "  Board view ", description: "**Bold**" },
      t1,
    );
    expect(issue).toMatchObject({
      key: "ASH-1",
      boardKey: "ASH",
      number: 1,
      type: "story",
      title: "Board view",
      description: "**Bold**",
      readiness: "needs_triage",
      columnId: backlog?.id,
      version: 1,
      createdAt: t1.toISOString(),
      updatedAt: t1.toISOString(),
    });
    expect(createIssue(db, person, "ASH", { type: "bug", title: "B" }).description).toBe("");
  });

  it("lands at the bottom of the leftmost Backlog column when a board has several", () => {
    const db = setup();
    const ideas = addColumn(db, person, "ASH", { name: "Ideas", category: "backlog" });
    updateColumn(db, person, "ASH", ideas.id, { position: 0 });
    const first = createIssue(db, person, "ASH", { type: "task", title: "A" });
    const second = createIssue(db, person, "ASH", { type: "task", title: "B" });
    expect(first.columnId).toBe(ideas.id);
    expect(second.columnId).toBe(ideas.id);
    expect(second.rank < first.rank).toBe(true);
  });

  it("uses the leftmost Todo column when the board has no Backlog column", () => {
    const db = setup();
    const backlog = listColumns(db, "ASH").find((c) => c.category === "backlog");
    if (backlog) removeColumn(db, person, "ASH", backlog.id);
    const ready = addColumn(db, person, "ASH", { name: "Ready", category: "todo" });
    updateColumn(db, person, "ASH", ready.id, { position: 0 });
    expect(createIssue(db, person, "ASH", { type: "task", title: "T" }).columnId).toBe(ready.id);
  });

  it("puts the issue in the column the caller names over the Backlog default", () => {
    const db = setup();
    const todo = listColumns(db, "ASH").find((c) => c.category === "todo");
    const issue = createIssue(db, person, "ASH", { type: "task", title: "T", columnId: todo?.id });
    expect(issue.columnId).toBe(todo?.id);
  });

  it("creates at the bottom of a chosen column on the board", () => {
    const db = setup();
    const backlog = listColumns(db, "ASH").find((c) => c.category === "backlog");
    const first = createIssue(db, person, "ASH", {
      type: "task",
      title: "A",
      columnId: backlog?.id,
    });
    const second = createIssue(db, person, "ASH", {
      type: "bug",
      title: "B",
      columnId: backlog?.id,
    });
    expect(first).toMatchObject({ columnId: backlog?.id, readiness: "needs_triage" });
    expect(second.columnId).toBe(backlog?.id);
    expect(second.rank < first.rank).toBe(true);
  });

  it("refuses a column that is not on the board, creating nothing", () => {
    const db = setup();
    createBoard(db, person, { key: "KIN", name: "Kindling" });
    const other = listColumns(db, "KIN")[0];
    const err = errorOf(() =>
      createIssue(db, person, "ASH", { type: "task", title: "T", columnId: other?.id }),
    );
    expect(err).toMatchObject({ code: "validation_failed" });
    expect(err.message).toContain("at columnId");
    expect(createIssue(db, person, "ASH", { type: "task", title: "T" }).key).toBe("ASH-1");
  });

  it("numbers issues per board from 1 and never reuses a number", () => {
    const db = setup();
    createBoard(db, person, { key: "KIN", name: "Kindling" });
    expect(createIssue(db, person, "ASH", { type: "task", title: "a" }).key).toBe("ASH-1");
    expect(createIssue(db, person, "ASH", { type: "task", title: "b" }).key).toBe("ASH-2");
    expect(createIssue(db, person, "KIN", { type: "task", title: "c" }).key).toBe("KIN-1");
    // Even if the newest issue's row went away (which the database refuses
    // outside this test), its number stays used.
    const third = createIssue(db, person, "ASH", { type: "task", title: "c" });
    db.$client.exec("PRAGMA foreign_keys = OFF; DROP TRIGGER issues_no_delete");
    db.delete(issues).run();
    expect(createIssue(db, person, "ASH", { type: "task", title: "d" }).number).toBe(
      third.number + 1,
    );
  });

  it("never hands two connections the same number", () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlog-issues-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const a = openDatabase(join(dir, "a.db"));
    const b = openDatabase(join(dir, "a.db"));
    cleanup.push(a.close, b.close);
    createBoard(a.db, person, { key: "ASH", name: "Ashlog" });
    const numbers: number[] = [];
    for (let i = 0; i < 10; i++) {
      const db = i % 2 ? b.db : a.db;
      numbers.push(createIssue(db, person, "ASH", { type: "task", title: `t${i}` }).number);
    }
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("gets an issue by key, ignoring case, or by id", () => {
    const db = setup();
    const issue = createIssue(db, person, "ASH", { type: "spike", title: "Probe" });
    expect(getIssue(db, "ASH-1")).toEqual(issue);
    expect(getIssue(db, "ash-1")).toEqual(issue);
    expect(getIssue(db, issue.id)).toEqual(issue);
    expect(getIssue(db, String(issue.id))).toEqual(issue);
    for (const ref of ["ASH-2", "NOPE-1", "ASH-0", "ASH", "999", "x"]) {
      expect(errorOf(() => getIssue(db, ref)).code).toBe("not_found");
    }
  });

  it("only takes the five ticket types, and a 1-255 character title", () => {
    const db = setup();
    expect([...TICKET_TYPES]).toEqual(["epic", "story", "task", "bug", "spike"]);
    for (const type of TICKET_TYPES) createIssue(db, person, "ASH", { type, title: type });
    const bad = [
      { type: "feature", title: "x" },
      { type: "task", title: "   " },
      { type: "task", title: "x".repeat(256) },
      { title: "no type" },
    ];
    for (const input of bad) {
      expect(errorOf(() => createIssue(db, person, "ASH", input as never)).code).toBe(
        "validation_failed",
      );
    }
    expect(errorOf(() => createIssue(db, person, "NOPE", { type: "task", title: "x" })).code).toBe(
      "not_found",
    );
  });

  it("updates type, title and description, bumping the version once per change", () => {
    const db = setup();
    createIssue(db, person, "ASH", { type: "task", title: "Old" }, t0);
    const updated = updateIssue(
      db,
      person,
      "ash-1",
      { type: "bug", title: "New", description: "d" },
      t1,
    );
    expect(updated).toMatchObject({ type: "bug", title: "New", description: "d", version: 2 });
    expect(updated.updatedAt).toBe(t1.toISOString());
    expect(getIssue(db, "ASH-1")).toEqual(updated);
    expect(updateIssue(db, person, "ASH-1", { title: "New" })).toEqual(updated);
    expect(errorOf(() => updateIssue(db, person, "ASH-1", { type: "chore" } as never)).code).toBe(
      "validation_failed",
    );
  });

  it("applies an update with a matching if_version, and refuses a stale one with the current issue", () => {
    const db = setup();
    createIssue(db, person, "ASH", { type: "task", title: "One" });
    expect(updateIssue(db, person, "ASH-1", { title: "Two", if_version: 1 }).version).toBe(2);
    const err = errorOf(() => updateIssue(db, person, "ASH-1", { title: "Three", if_version: 1 }));
    expect(err.code).toBe("conflict");
    expect(err.status).toBe(409);
    expect(err.current).toMatchObject({ key: "ASH-1", title: "Two", version: 2 });
    expect(err.toBody().current).toEqual(getIssue(db, "ASH-1"));
    expect(getIssue(db, "ASH-1").title).toBe("Two");
  });
});

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});
