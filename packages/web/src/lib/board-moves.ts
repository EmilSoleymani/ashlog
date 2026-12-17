import type { BoardCard, BoardView } from "./queries.ts";

// Where a Move to... choice puts a card on the Board view (docs/ui/board.md).
// Rank lives on the issue and orders a whole column; a cell (one epic's row in
// one column) shows its cards by rank, so "top of the cell" is just above the
// cell's first card. The server keeps every rule; these only pick the anchor.

/** A place in a column, as PATCH /issues/{ref} takes it. */
export type Position = "top" | "bottom" | { before: string } | { after: string };

/** What one move sends: any of column, parent (epic key, or null for No epic) and place. */
export interface MovePatch {
  columnId?: number;
  parent?: string | null;
  position?: Position;
}

/** The cards in one cell, by rank (highest first), leaving out `skip`. */
function cell(view: BoardView, epic: string | null, columnId: number, skip: string) {
  const row = view.rows.find((r) => (r.epic?.key ?? null) === epic);
  return (row?.cards ?? []).filter((c) => c.columnId === columnId && c.key !== skip);
}

/** The top or bottom of a cell, for `card`; an empty cell takes the column's edge. */
export function cellEdge(
  view: BoardView,
  card: BoardCard,
  epic: string | null,
  columnId: number,
  edge: "top" | "bottom",
): Position {
  const cards = cell(view, epic, columnId, card.key);
  const anchor = edge === "top" ? cards[0] : cards.at(-1);
  if (!anchor) return edge;
  return edge === "top" ? { before: anchor.key } : { after: anchor.key };
}

/**
 * The patch that puts `card` back where it is now: its column, its epic, and
 * just below the card ranked next above it in the column (or the top).
 */
export function placementOf(view: BoardView, card: BoardCard, epic: string | null): MovePatch {
  let above: BoardCard | undefined;
  for (const row of view.rows) {
    for (const other of row.cards) {
      if (other.key === card.key || other.columnId !== card.columnId) continue;
      if (other.rank > card.rank && (!above || other.rank < above.rank)) above = other;
    }
  }
  return {
    columnId: card.columnId,
    parent: epic,
    position: above ? { after: above.key } : "top",
  };
}
