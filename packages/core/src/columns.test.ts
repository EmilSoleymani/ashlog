import { describe, expect, it } from "vitest";
import { issues } from "./db/schema.ts";
import {
  AshlogError,
  addColumn,
  createBoard,
  createTestDatabase,
  DEFAULT_PERSON,
  getBoard,
  listBoards,
  listColumns,
  removeColumn,
  updateColumn,
} from "./index.ts";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  const idOf = (name: string) => {
    const column = listColumns(db, "ASH").find((c) => c.name === name);
    if (!column) throw new Error(`no column ${name}`);
    return column.id;
  };
  const names = () => listColumns(db, "ASH").map((c) => c.name);
  return { db, idOf, names };
}

describe("columns", () => {
  it("gives a new board one column per status category, in order", () => {
    const { db } = setup();
    const columns = listColumns(db, "ash");
    expect(columns.map((c) => [c.position, c.name, c.category])).toEqual([
      [0, "Backlog", "backlog"],
      [1, "Todo", "todo"],
      [2, "In progress", "in_progress"],
      [3, "In review", "in_review"],
      [4, "Done", "done"],
      [5, "Canceled", "canceled"],
    ]);
    expect(columns[0]).toMatchObject({ createdAt: t0.toISOString(), updatedAt: t0.toISOString() });
  });

  it("returns a board's columns in order when reading boards", () => {
    const { db } = setup();
    const names = ["Backlog", "Todo", "In progress", "In review", "Done", "Canceled"];
    expect(getBoard(db, "ASH").columns.map((c) => c.name)).toEqual(names);
    createBoard(db, person, { key: "KIN", name: "Kindling" });
    expect(listBoards(db).map((b) => b.columns.map((c) => c.name))).toEqual([names, names]);
  });

  it("adds a column at the end by default, or at a position", () => {
    const { db, names } = setup();
    const qa = addColumn(db, person, "ASH", { name: "QA", category: "in_review" }, t1);
    expect(qa).toMatchObject({ name: "QA", category: "in_review", position: 6 });
    addColumn(db, person, "ASH", { name: "Ready", category: "todo", position: 2 });
    expect(names()).toEqual([
      "Backlog",
      "Todo",
      "Ready",
      "In progress",
      "In review",
      "Done",
      "Canceled",
      "QA",
    ]);
    expect(listColumns(db, "ASH").map((c) => c.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("refuses a bad name, category or position when adding", () => {
    const { db } = setup();
    expect(codeOf(() => addColumn(db, person, "ASH", { name: " ", category: "todo" }))).toBe(
      "validation_failed",
    );
    // biome-ignore lint/suspicious/noExplicitAny: an unknown category from outside
    const bad = { name: "X", category: "blocked" } as any;
    expect(codeOf(() => addColumn(db, person, "ASH", bad))).toBe("validation_failed");
    expect(
      codeOf(() => addColumn(db, person, "ASH", { name: "X", category: "todo", position: 7 })),
    ).toBe("validation_failed");
    expect(codeOf(() => addColumn(db, person, "NOPE", { name: "X", category: "todo" }))).toBe(
      "not_found",
    );
  });

  it("renames a column and bumps its updatedAt", () => {
    const { db, idOf } = setup();
    const renamed = updateColumn(db, person, "ASH", idOf("Todo"), { name: "  To do  " }, t1);
    expect(renamed).toMatchObject({ name: "To do", category: "todo", updatedAt: t1.toISOString() });
  });

  it("reorders a column, shifting the others", () => {
    const { db, idOf, names } = setup();
    expect(updateColumn(db, person, "ASH", idOf("Done"), { position: 1 }).position).toBe(1);
    expect(names()).toEqual(["Backlog", "Done", "Todo", "In progress", "In review", "Canceled"]);
    updateColumn(db, person, "ASH", idOf("Backlog"), { position: 5 });
    expect(names()).toEqual(["Done", "Todo", "In progress", "In review", "Canceled", "Backlog"]);
    expect(codeOf(() => updateColumn(db, person, "ASH", idOf("Todo"), { position: 6 }))).toBe(
      "validation_failed",
    );
  });

  it("only finds a column on its own board", () => {
    const { db, idOf } = setup();
    createBoard(db, person, { key: "KIN", name: "Kindling" });
    expect(codeOf(() => updateColumn(db, person, "KIN", idOf("Todo"), { name: "x" }))).toBe(
      "not_found",
    );
    expect(codeOf(() => removeColumn(db, person, "KIN", idOf("Backlog")))).toBe("not_found");
    expect(codeOf(() => updateColumn(db, person, "ASH", 9999, { name: "x" }))).toBe("not_found");
  });

  it("removes a column and closes the gap", () => {
    const { db, idOf, names } = setup();
    removeColumn(db, person, "ASH", idOf("In review"));
    expect(names()).toEqual(["Backlog", "Todo", "In progress", "Done", "Canceled"]);
    expect(listColumns(db, "ASH").map((c) => c.position)).toEqual([0, 1, 2, 3, 4]);
  });

  it("refuses to leave a board without a Todo or a Done column", () => {
    const { db, idOf } = setup();
    expect(codeOf(() => removeColumn(db, person, "ASH", idOf("Todo")))).toBe(
      "column_category_required",
    );
    expect(codeOf(() => removeColumn(db, person, "ASH", idOf("Done")))).toBe(
      "column_category_required",
    );
    // Other categories may go entirely.
    removeColumn(db, person, "ASH", idOf("Backlog"));
    removeColumn(db, person, "ASH", idOf("Canceled"));
    // A second Todo column lets the first one go.
    addColumn(db, person, "ASH", { name: "Next", category: "todo" });
    removeColumn(db, person, "ASH", idOf("Todo"));
    expect(listColumns(db, "ASH").map((c) => c.name)).toEqual([
      "In progress",
      "In review",
      "Done",
      "Next",
    ]);
  });

  it("refuses to remove a column that still holds issues", () => {
    const { db, idOf } = setup();
    const board = getBoard(db, "ASH");
    db.insert(issues)
      .values({
        boardId: board.id,
        columnId: idOf("In review"),
        number: 1,
        type: "task",
        title: "Held",
        readiness: "needs_triage",
        rank: "V",
        createdAt: t0.toISOString(),
        updatedAt: t0.toISOString(),
      })
      .run();
    expect(codeOf(() => removeColumn(db, person, "ASH", idOf("In review")))).toBe(
      "column_not_empty",
    );
    expect(listColumns(db, "ASH")).toHaveLength(6);
  });
});
