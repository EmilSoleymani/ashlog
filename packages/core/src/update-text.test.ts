import { describe, expect, it } from "vitest";
import { countWords, issueKeysIn, UPDATE_WORD_LIMIT } from "./update-text.ts";

describe("countWords", () => {
  it("counts runs of non-whitespace", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\t ")).toBe(0);
    expect(countWords("one")).toBe(1);
    expect(countWords("  Shipped ASH-14,\n\nnext:  the   board. ")).toBe(5);
    expect(countWords("- [x] done")).toBe(3);
  });

  it("puts the limit at 250", () => {
    expect(UPDATE_WORD_LIMIT).toBe(250);
    expect(countWords("word ".repeat(UPDATE_WORD_LIMIT))).toBe(250);
  });
});

describe("issueKeysIn", () => {
  it("finds issue keys once each, in the order first typed", () => {
    expect(issueKeysIn("Shipped ASH-14 and WEB2-3; ASH-14 again, then (ASH-2).")).toEqual([
      "ASH-14",
      "WEB2-3",
      "ASH-2",
    ]);
  });

  it("finds keys at the edges and in Markdown", () => {
    expect(issueKeysIn("ASH-1\n- `ASH-2`\n**ASH-3**")).toEqual(["ASH-1", "ASH-2", "ASH-3"]);
  });

  it("skips what only looks like a key", () => {
    expect(issueKeysIn("ash-1 A-1 ASH-0 ASH-01 XASH-1x ASH-1-2 pre-ASH-3 ABCDEFGHIJK-1")).toEqual(
      [],
    );
  });
});
