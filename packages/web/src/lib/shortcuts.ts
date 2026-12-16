/**
 * The keyboard shortcuts of docs/ui/app-shell.md decision 6. One table drives
 * both the key handling and the `?` help, so the help lists exactly the
 * shortcuts that are wired up.
 */

export type ShortcutAction =
  | { kind: "new-issue" }
  | { kind: "board-switcher" }
  | { kind: "board"; index: number }
  | { kind: "view"; view: "list" | "board" | "epics" }
  | { kind: "page"; page: "questions" | "roster" }
  | { kind: "toggle-sidebar" }
  | { kind: "toggle-theme" }
  | { kind: "help" };

export interface Shortcut {
  /** One key, or `g` then a key. Letters are lower case. */
  keys: readonly string[];
  label: string;
  action: ShortcutAction;
}

/** How long, in milliseconds, a `G` waits for its second key. */
export const SEQUENCE_TIMEOUT_MS = 1000;

const BOARD_KEYS = Array.from({ length: 9 }, (_, i) => String(i + 1));

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: ["c"], label: "New issue", action: { kind: "new-issue" } },
  { keys: ["s"], label: "Open the board switcher", action: { kind: "board-switcher" } },
  ...BOARD_KEYS.map((key, index) => ({
    keys: [key],
    label: `Jump to board ${key}`,
    action: { kind: "board", index } as const,
  })),
  { keys: ["g", "l"], label: "Go to List", action: { kind: "view", view: "list" } },
  { keys: ["g", "b"], label: "Go to Board", action: { kind: "view", view: "board" } },
  { keys: ["g", "e"], label: "Go to Epics", action: { kind: "view", view: "epics" } },
  { keys: ["g", "q"], label: "Go to Questions", action: { kind: "page", page: "questions" } },
  { keys: ["g", "r"], label: "Go to Roster", action: { kind: "page", page: "roster" } },
  { keys: ["["], label: "Collapse or expand the sidebar", action: { kind: "toggle-sidebar" } },
  { keys: ["t"], label: "Toggle the theme", action: { kind: "toggle-theme" } },
  { keys: ["?"], label: "Show keyboard shortcuts", action: { kind: "help" } },
];

/** A row of the help dialog: the keys as shown, and what they do. */
export interface HelpRow {
  keys: readonly string[];
  label: string;
}

/** The help rows: the table with `1`-`9` folded into one row, then Esc. */
export function helpRows(): HelpRow[] {
  const rows: HelpRow[] = [];
  for (const s of SHORTCUTS) {
    if (s.action.kind === "board") {
      if (s.action.index === 0) rows.push({ keys: ["1", "9"], label: "Jump to board 1 to 9" });
      continue;
    }
    rows.push({ keys: s.keys.map((k) => k.toUpperCase()), label: s.label });
  }
  // Each dialog and menu closes itself on Esc.
  rows.push({ keys: ["Esc"], label: "Close any dialog or menu" });
  return rows;
}

export interface KeyResult {
  action?: ShortcutAction;
  /** Set when the key started a `G` sequence: the time it did. */
  sequenceSince?: number;
}

/**
 * What a key press does. `sequenceSince` is when a pending `G` was pressed;
 * after SEQUENCE_TIMEOUT_MS it no longer counts and the key stands alone.
 */
export function resolveKey(key: string, now: number, sequenceSince?: number): KeyResult {
  const k = key.toLowerCase();
  if (sequenceSince !== undefined && now - sequenceSince <= SEQUENCE_TIMEOUT_MS) {
    const second = SHORTCUTS.find((s) => s.keys.length === 2 && s.keys[1] === k);
    if (second) return { action: second.action };
  }
  if (k === "g") return { sequenceSince: now };
  const single = SHORTCUTS.find((s) => s.keys.length === 1 && s.keys[0] === k);
  return single ? { action: single.action } : {};
}

/** Shortcuts stay quiet while the person types in a field or an editor. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return (
    !!el && (el.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))
  );
}
