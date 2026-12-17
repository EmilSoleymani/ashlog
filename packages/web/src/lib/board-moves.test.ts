import { describe, expect, it } from "vitest";
import { cellEdge, placementOf } from "./board-moves.ts";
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
