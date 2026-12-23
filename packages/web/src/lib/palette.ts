import type { Board, TicketType } from "./queries.ts";
import type { Theme } from "./theme.ts";

// The command palette's items (#158, docs/ui/app-shell.md decision 5): actions,
// pages, boards and issues. Everything but the issues is known up front and
// filtered here; the issues come from the search API, which already ranks an
// exact key first.

export type Group = "Actions" | "Pages" | "Boards" | "Issues";

/** What picking an item does. */
export type Target =
  | { kind: "new-issue" }
  | { kind: "toggle-theme" }
  | { kind: "board-page"; page: "list" | "board" | "epics"; board: string }
  | {
      kind: "page";
      page: "questions" | "needs-rework" | "roster" | "pull-requests" | "settings";
    }
  | { kind: "issue"; key: string };

export interface PaletteItem {
  id: string;
  group: Group;
  label: string;
  /** Extra words the filter matches besides the label, such as a board's key. */
  terms?: string;
  /** Shown before the label: an issue's key or a board's key. */
  key?: string;
  type?: TicketType;
  target: Target;
}

/** An issue as the search API answers it (concise). */
export interface FoundIssue {
  key: string;
  title: string;
  type: TicketType;
}

/** The actions, pages and boards; pages of a board need a current board. */
export function fixedItems(boards: Board[], current: Board | undefined, theme: Theme) {
  const items: PaletteItem[] = [];
  if (boards.length > 0) {
    items.push({
      id: "new-issue",
      group: "Actions",
      label: "New issue",
      terms: "create",
      target: { kind: "new-issue" },
    });
  }
  items.push({
    id: "toggle-theme",
    group: "Actions",
    label: `Switch to ${theme === "dark" ? "light" : "dark"} theme`,
    terms: "theme",
    target: { kind: "toggle-theme" },
  });
  if (current) {
    for (const [page, name] of [
      ["list", "List"],
      ["board", "Board"],
      ["epics", "Epics"],
    ] as const) {
      items.push({
        id: `page-${page}`,
        group: "Pages",
        label: name,
        terms: current.name,
        key: current.key,
        target: { kind: "board-page", page, board: current.key },
      });
    }
  }
  for (const [page, name] of [
    ["questions", "Questions"],
    ["needs-rework", "Needs rework"],
    ["roster", "Roster"],
    ["pull-requests", "PRs in flight"],
    ["settings", "Settings"],
  ] as const) {
    items.push({ id: `page-${page}`, group: "Pages", label: name, target: { kind: "page", page } });
  }
  for (const board of boards) {
    items.push({
      id: `board-${board.key}`,
      group: "Boards",
      label: board.name,
      key: board.key,
      target: { kind: "board-page", page: "list", board: board.key },
    });
  }
  return items;
}

/** Every word typed appears in the item's label, key or terms (any case). */
export function matches(item: PaletteItem, text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = [item.label, item.key, item.terms].join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

const ORDER: Group[] = ["Actions", "Pages", "Boards", "Issues"];

/**
 * The list the palette shows for this text: the fixed items that match, then
 * the issues. When the text is an issue's key that issue comes first of all.
 * No text shows the fixed items only.
 */
export function paletteItems(fixed: PaletteItem[], issues: FoundIssue[], text: string) {
  const typed = text.trim();
  const found: PaletteItem[] = typed
    ? issues.map((issue) => ({
        id: `issue-${issue.key}`,
        group: "Issues",
        label: issue.title,
        key: issue.key,
        type: issue.type,
        target: { kind: "issue", key: issue.key },
      }))
    : [];
  const byKey = found.find((item) => item.key?.toUpperCase() === typed.toUpperCase());
  const rest = [...fixed.filter((item) => matches(item, typed)), ...found].filter(
    (item) => item !== byKey,
  );
  rest.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
  return byKey ? [byKey, ...rest] : rest;
}

/** The board an issue key belongs to: everything before its last dash. */
export function boardOfIssue(key: string): string {
  return key.slice(0, key.lastIndexOf("-"));
}

/** Arrow keys move through the list and wrap at either end. */
export function moveActive(active: number, delta: number, length: number): number {
  if (length === 0) return 0;
  return (((active + delta) % length) + length) % length;
}
