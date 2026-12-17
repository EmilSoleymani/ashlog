import { describe, expect, it } from "vitest";
import { helpRows, isTyping, resolveKey, SEQUENCE_TIMEOUT_MS, SHORTCUTS } from "./shortcuts.ts";

describe("resolveKey", () => {
  it("maps single keys, case-insensitively", () => {
    expect(resolveKey("c", 0).action).toEqual({ kind: "new-issue" });
    expect(resolveKey("C", 0).action).toEqual({ kind: "new-issue" });
    expect(resolveKey("s", 0).action).toEqual({ kind: "board-switcher" });
    expect(resolveKey("[", 0).action).toEqual({ kind: "toggle-sidebar" });
    expect(resolveKey("t", 0).action).toEqual({ kind: "toggle-theme" });
    expect(resolveKey("?", 0).action).toEqual({ kind: "help" });
  });

  it("maps 1 to 9 to the boards in menu order", () => {
    expect(resolveKey("1", 0).action).toEqual({ kind: "board", index: 0 });
    expect(resolveKey("9", 0).action).toEqual({ kind: "board", index: 8 });
    expect(resolveKey("0", 0)).toEqual({});
  });

  it("starts a G sequence and finishes it with the second key", () => {
    const g = resolveKey("g", 100);
    expect(g).toEqual({ sequenceSince: 100 });
    expect(resolveKey("l", 200, g.sequenceSince).action).toEqual({ kind: "view", view: "list" });
    expect(resolveKey("b", 200, 100).action).toEqual({ kind: "view", view: "board" });
    expect(resolveKey("e", 200, 100).action).toEqual({ kind: "view", view: "epics" });
    expect(resolveKey("q", 200, 100).action).toEqual({ kind: "page", page: "questions" });
    expect(resolveKey("R", 200, 100).action).toEqual({ kind: "page", page: "roster" });
  });

  it("drops a G after the pause, so the key stands alone", () => {
    const late = 100 + SEQUENCE_TIMEOUT_MS + 1;
    expect(resolveKey("l", late, 100)).toEqual({});
    expect(resolveKey("b", late, 100)).toEqual({});
  });

  it("ignores second keys without a G and unknown keys", () => {
    expect(resolveKey("l", 0)).toEqual({});
    expect(resolveKey("x", 0)).toEqual({});
    expect(resolveKey("Enter", 0)).toEqual({});
  });

  it("lets a single-key shortcut through after a G", () => {
    expect(resolveKey("t", 50, 0).action).toEqual({ kind: "toggle-theme" });
  });
});

describe("helpRows", () => {
  it("lists every wired shortcut once, with 1-9 folded and Esc last", () => {
    const rows = helpRows();
    const boards = SHORTCUTS.filter((s) => s.action.kind === "board").length;
    expect(rows).toHaveLength(SHORTCUTS.length - boards + 1 + 1);
    expect(rows.find((r) => r.keys.join() === "1,9")?.label).toBe("Jump to board 1 to 9");
    expect(rows.at(-1)?.keys).toEqual(["Esc"]);
  });

  it("only shows keys that resolve to an action", () => {
    for (const row of helpRows()) {
      if (row.keys[0] === "Esc") continue;
      const [first, second] = row.keys.map((k) => k.toLowerCase());
      const result =
        second && first === "g" ? resolveKey(second, 1, 0) : resolveKey(first ?? "", 0);
      expect(result.action, row.label).toBeDefined();
      if (row.keys.join() === "1,9") expect(resolveKey("9", 0).action).toBeDefined();
    }
  });
});

describe("isTyping", () => {
  it("is true in fields and editors only", () => {
    const el = (tagName: string, isContentEditable = false) =>
      ({ tagName, isContentEditable }) as unknown as EventTarget;
    expect(isTyping(el("INPUT"))).toBe(true);
    expect(isTyping(el("TEXTAREA"))).toBe(true);
    expect(isTyping(el("SELECT"))).toBe(true);
    expect(isTyping(el("DIV", true))).toBe(true);
    expect(isTyping(el("BUTTON"))).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});
