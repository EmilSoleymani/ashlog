import { describe, expect, it } from "vitest";
import {
  cellEdge,
  cellId,
  cellsOf,
  dropMove,
  keyStep,
  placementOf,
  type Step,
} from "./board-moves.ts";
import type { BoardCard, BoardView } from "./queries.ts";

const card = (key: string, columnId: number, rank: string) =>
  ({ key, columnId, rank }) as BoardCard;

// Two columns (1, 2). Epic ASH-1 holds A (col 1, rank m) and B (col 1, rank f);
// No epic holds C (col 1, rank t) and D (col 2, rank m). Rows list cards by rank.
const view = {
  columns: [],
  rows: [
    { epic: { key: "ASH-1" }, cards: [card("A", 1, "m"), card("B", 1, "f")] },
    { epic: null, cards: [card("C", 1, "t"), card("D", 2, "m")] },
  ],
} as unknown as BoardView;

describe("Move to... placement", () => {
  it("anchors the top or bottom of a cell on its first or last other card", () => {
    const d = card("D", 2, "m");
    expect(cellEdge(view, d, "ASH-1", 1, "top")).toEqual({ before: "A" });
    expect(cellEdge(view, d, "ASH-1", 1, "bottom")).toEqual({ after: "B" });
  });

  it("leaves the moved card out of its own cell", () => {
    const a = card("A", 1, "m");
    expect(cellEdge(view, a, "ASH-1", 1, "top")).toEqual({ before: "B" });
    expect(cellEdge(view, card("D", 2, "m"), null, 2, "bottom")).toBe("bottom");
  });

  it("takes the column's edge for an empty cell", () => {
    const b = card("B", 1, "f");
    expect(cellEdge(view, b, "ASH-1", 2, "top")).toBe("top");
    expect(cellEdge(view, b, "ASH-9", 1, "bottom")).toBe("bottom");
  });

  it("puts a card back below the card ranked next above it in the whole column", () => {
    expect(placementOf(view, card("B", 1, "f"), "ASH-1")).toEqual({
      columnId: 1,
      parent: "ASH-1",
      position: { after: "A" },
    });
    // A's next card above is C, in another row of the same column.
    expect(placementOf(view, card("A", 1, "m"), "ASH-1").position).toEqual({ after: "C" });
    expect(placementOf(view, card("C", 1, "t"), null)).toEqual({
      columnId: 1,
      parent: null,
      position: "top",
    });
  });
});

describe("drag and drop", () => {
  const board = {
    ...view,
    columns: [
      { id: 1, name: "To do" },
      { id: 2, name: "Done" },
    ],
    rows: view.rows.map((row) => ({
      ...row,
      epic: row.epic && { key: row.epic.key, title: "Sign-in" },
    })),
  } as unknown as BoardView;
  const [a, b] = view.rows[0]?.cards ?? [];
  const [c] = view.rows[1]?.cards ?? [];

  if (!a || !b || !c) throw new Error("fixture");

  it("lists every cell's keys by rank, empty cells included", () => {
    expect(cellsOf(board)).toEqual({
      [cellId("ASH-1", 1)]: ["A", "B"],
      [cellId("ASH-1", 2)]: [],
      [cellId(null, 1)]: ["C"],
      [cellId(null, 2)]: ["D"],
    });
  });

  it("does nothing when the card ends where it started", () => {
    expect(dropMove(board, cellsOf(board), a.key)).toBeNull();
  });

  it("reorders within a cell between the new neighbours", () => {
    const cells = { ...cellsOf(board), [cellId("ASH-1", 1)]: ["B", "A"] };
    expect(dropMove(board, cells, a.key)).toEqual({
      card: a,
      patch: { position: { after: "B" } },
      undo: { columnId: 1, parent: "ASH-1", position: { after: "C" } },
      done: "Moved A within its cell.",
    });
    expect(dropMove(board, cells, b.key)?.patch).toEqual({ position: { before: "A" } });
  });

  it("changes the column, sending only what changed", () => {
    const cells = { ...cellsOf(board), [cellId("ASH-1", 1)]: ["A"], [cellId("ASH-1", 2)]: ["B"] };
    const move = dropMove(board, cells, b.key);
    expect(move?.patch).toEqual({ columnId: 2, position: "top" });
    expect(move?.done).toBe("Moved B to Done.");
  });

  it("changes the parent, or clears it in No epic", () => {
    const into = { ...cellsOf(board), [cellId(null, 1)]: [], [cellId("ASH-1", 2)]: ["C"] };
    const move = dropMove(board, into, c.key);
    expect(move?.patch).toEqual({ columnId: 2, parent: "ASH-1", position: "top" });
    expect(move?.done).toBe("Moved C to Done in ASH-1 Sign-in.");
    const out = { ...cellsOf(board), [cellId("ASH-1", 1)]: ["B"], [cellId(null, 1)]: ["C", "A"] };
    expect(dropMove(board, out, a.key)).toMatchObject({
      patch: { parent: null, position: { after: "C" } },
      done: "Moved A to No epic.",
    });
  });
});

describe("keyboard steps", () => {
  // Rows ASH-1 and No epic, columns 1 and 2.
  const cells = {
    [cellId("ASH-1", 1)]: ["A", "B"],
    [cellId("ASH-1", 2)]: [],
    [cellId(null, 1)]: ["C"],
    [cellId(null, 2)]: ["D"],
  };
  const step = (key: string, s: Step) => keyStep(cells, ["ASH-1", null], [1, 2], key, s);

  it("passes the cards in its cell before leaving it", () => {
    expect(step("A", "down")?.[cellId("ASH-1", 1)]).toEqual(["B", "A"]);
    expect(step("B", "up")?.[cellId("ASH-1", 1)]).toEqual(["B", "A"]);
  });

  it("steps to the same column of the next row: the end going up, the start going down", () => {
    expect(step("B", "down")).toMatchObject({
      [cellId("ASH-1", 1)]: ["A"],
      [cellId(null, 1)]: ["B", "C"],
    });
    expect(step("D", "up")).toMatchObject({
      [cellId("ASH-1", 2)]: ["D"],
      [cellId(null, 2)]: [],
    });
  });

  it("steps left and right within its row, keeping its place where it can", () => {
    expect(step("B", "right")).toMatchObject({
      [cellId("ASH-1", 1)]: ["A"],
      [cellId("ASH-1", 2)]: ["B"],
    });
    expect(step("D", "left")?.[cellId(null, 1)]).toEqual(["D", "C"]);
  });

  it("stops at the board's edges", () => {
    expect(step("A", "up")).toBeNull();
    expect(step("C", "down")).toBeNull();
    expect(step("A", "left")).toBeNull();
    expect(step("D", "right")).toBeNull();
  });
});
