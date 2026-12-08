import { describe, expect, it } from "vitest";
import { rankBetween } from "./rank.ts";

describe("rankBetween", () => {
  it("finds a key strictly between two keys, or past either end", () => {
    const mid = rankBetween("", null);
    const above = rankBetween(mid, null);
    const below = rankBetween("", mid);
    expect(below < mid && mid < above).toBe(true);
    for (const [low, high] of [
      ["V", "W"],
      ["V", "V1"],
      ["Vz", "W"],
      ["1", "2"],
      ["", "01"],
    ] as const) {
      const key = rankBetween(low, high);
      expect(key > low && key < high, `${low} < ${key} < ${high}`).toBe(true);
      expect(key.endsWith("0")).toBe(false);
    }
  });

  it("refuses bounds out of order", () => {
    expect(() => rankBetween("W", "V")).toThrow();
  });
});
