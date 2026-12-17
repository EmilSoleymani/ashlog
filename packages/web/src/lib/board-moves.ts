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

/** One move the board asked for: the patch, the patch that undoes it, and what to say. */
export interface Move {
  card: BoardCard;
  patch: MovePatch;
  undo: MovePatch;
  done: string;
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

// Drag and drop (#147): each epic-by-column cell is a sortable group, so the
// board during a drag is a record of cells, each its card keys in order.

/** The card keys in each cell, by cell id; the order is the cell's order on screen. */
export type Cells = Record<string, string[]>;

/** The id of `epic`'s cell in a column (null is No epic); never an issue key. */
export function cellId(epic: string | null, columnId: number): string {
  return `cell:${epic ?? ""}:${columnId}`;
}

function parseCell(id: string): { epic: string | null; columnId: number } {
  const [, epic = "", column = ""] = id.split(":");
  return { epic: epic || null, columnId: Number(column) };
}

/** Every cell of the board as the server ranked it, empty ones included. */
export function cellsOf(view: BoardView): Cells {
  const cells: Cells = {};
  for (const row of view.rows) {
    for (const column of view.columns) {
      cells[cellId(row.epic?.key ?? null, column.id)] = row.cards
        .filter((c) => c.columnId === column.id)
        .map((c) => c.key);
    }
  }
  return cells;
}

function locate(cells: Cells, key: string) {
  for (const [cell, keys] of Object.entries(cells)) {
    const index = keys.indexOf(key);
    if (index !== -1) return { cell, index, keys };
  }
  return null;
}

/** How a row is named in messages: the epic's key and title, or No epic. */
function rowName(view: BoardView, epic: string | null) {
  const row = view.rows.find((r) => (r.epic?.key ?? null) === epic);
  return row?.epic ? `${row.epic.key} ${row.epic.title}` : "No epic";
}

/**
 * The move a drop makes: card `key` dropped where it sits in `cells`. It sends
 * the column and the epic only when they change, and always the place between
 * its new neighbours. Null when the card did not move.
 */
export function dropMove(view: BoardView, cells: Cells, key: string): Move | null {
  const at = locate(cells, key);
  const was = locate(cellsOf(view), key);
  const row = view.rows.find((r) => r.cards.some((c) => c.key === key));
  const card = row?.cards.find((c) => c.key === key);
  if (!at || !was || !row || !card || (at.cell === was.cell && at.index === was.index)) {
    return null;
  }
  const epic = row.epic?.key ?? null;
  const target = parseCell(at.cell);
  const above = at.keys[at.index - 1];
  const below = at.keys[at.index + 1];
  const patch: MovePatch = {
    position: above ? { after: above } : below ? { before: below } : "top",
  };
  const where: string[] = [];
  if (target.columnId !== card.columnId) {
    patch.columnId = target.columnId;
    where.push(view.columns.find((c) => c.id === target.columnId)?.name ?? "");
  }
  if (target.epic !== epic) {
    patch.parent = target.epic;
    where.push(rowName(view, target.epic));
  }
  const done = where.length
    ? `Moved ${card.key} to ${where.join(" in ")}.`
    : `Moved ${card.key} within its cell.`;
  return { card, patch, undo: placementOf(view, card, epic), done };
}

/** An arrow key's direction while a card is carried by keyboard. */
export type Step = "up" | "down" | "left" | "right";

/**
 * Where an arrow key carries card `key` on the board's grid of cells: up and
 * down pass the cards in its cell, then step to the same column of the row
 * above (to its end) or below (to its start); left and right step to the next
 * column in the same row, at the same place. `rows` lists the open rows (epic
 * keys, null for No epic) in order, `columns` the column ids. Null at an edge.
 */
export function keyStep(
  cells: Cells,
  rows: (string | null)[],
  columns: number[],
  key: string,
  step: Step,
): Cells | null {
  const at = locate(cells, key);
  if (!at) return null;
  const { epic, columnId } = parseCell(at.cell);
  const without = at.keys.filter((k) => k !== key);
  const put = (cell: string, index: number) => {
    const keys = cell === at.cell ? without : (cells[cell] ?? []);
    const next = { ...cells, [at.cell]: without };
    next[cell] = [...keys.slice(0, index), key, ...keys.slice(index)];
    return next;
  };
  if (step === "up" && at.index > 0) return put(at.cell, at.index - 1);
  if (step === "down" && at.index < without.length) return put(at.cell, at.index + 1);
  if (step === "up" || step === "down") {
    const row = rows[rows.indexOf(epic) + (step === "up" ? -1 : 1)];
    if (row === undefined) return null;
    const cell = cellId(row, columnId);
    return put(cell, step === "up" ? (cells[cell]?.length ?? 0) : 0);
  }
  const column = columns[columns.indexOf(columnId) + (step === "left" ? -1 : 1)];
  if (column === undefined) return null;
  const cell = cellId(epic, column);
  return put(cell, Math.min(at.index, cells[cell]?.length ?? 0));
}
