import { describe, expect, it } from "vitest";
import { boardOfIssue, fixedItems, moveActive, paletteItems } from "./palette.ts";
import type { Board } from "./queries.ts";

const board = (key: string, name: string) => ({ key, name }) as Board;
const ash = board("ASH", "Ashlog");
const web = board("WEB", "Website");

describe("command palette items", () => {
  it("lists actions, the current board's pages, the all-boards pages and every board", () => {
    const items = fixedItems([ash, web], ash, "light");
    expect(items.map((i) => `${i.group}: ${i.label}`)).toEqual([
      "Actions: New issue",
      "Actions: Switch to dark theme",
      "Pages: List",
      "Pages: Board",
      "Pages: Epics",
      "Pages: Questions",
      "Pages: Needs rework",
      "Pages: Roster",
      "Pages: PRs in flight",
      "Pages: Settings",
      "Boards: Ashlog",
      "Boards: Website",
    ]);
    expect(fixedItems([], undefined, "dark").map((i) => i.label)).toEqual([
      "Switch to light theme",
      "Questions",
      "Needs rework",
      "Roster",
      "PRs in flight",
      "Settings",
    ]);
  });

  it("filters by every word typed, matching labels, keys and terms in any case", () => {
    const fixed = fixedItems([ash, web], ash, "light");
    expect(paletteItems(fixed, [], "web").map((i) => i.label)).toEqual(["Website"]);
    expect(paletteItems(fixed, [], "THEME").map((i) => i.label)).toEqual(["Switch to dark theme"]);
    expect(paletteItems(fixed, [], "ashlog ep").map((i) => i.label)).toEqual(["Epics"]);
    expect(paletteItems(fixed, [], "  ")).toEqual(fixed);
  });

  it("adds the issues after the fixed items, and only once something is typed", () => {
    const fixed = fixedItems([ash], ash, "light");
    const issues = [{ key: "ASH-3", title: "Settings page", type: "task" as const }];
    expect(paletteItems(fixed, issues, "settings").map((i) => i.id)).toEqual([
      "page-settings",
      "issue-ASH-3",
    ]);
    expect(paletteItems(fixed, issues, "")).toHaveLength(fixed.length);
  });

  it("puts the issue whose key was typed first of all", () => {
    const fixed = fixedItems([ash], ash, "light");
    const issues = [
      { key: "ASH-12", title: "Board list", type: "bug" as const },
      { key: "ASH-120", title: "Other", type: "task" as const },
    ];
    const items = paletteItems(fixed, issues, "ash-12");
    expect(items[0]).toMatchObject({ key: "ASH-12", target: { kind: "issue", key: "ASH-12" } });
    expect(items[1]?.key).toBe("ASH-120");
    const words = paletteItems(fixed, [...issues].reverse(), "board");
    expect(words.map((i) => i.id)).toEqual(["page-board", "issue-ASH-120", "issue-ASH-12"]);
  });

  it("finds an issue's board and wraps arrow moves", () => {
    expect(boardOfIssue("ASH-12")).toBe("ASH");
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(1, 1, 3)).toBe(2);
    expect(moveActive(0, 1, 0)).toBe(0);
  });
});
