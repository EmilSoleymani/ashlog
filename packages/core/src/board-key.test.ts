import { describe, expect, it } from "vitest";
import { BOARD_KEY_PATTERN, boardKeyProblem } from "./board-key.ts";

describe("boardKeyProblem", () => {
  it("accepts keys the pattern accepts", () => {
    for (const key of ["AS", "ASH", "WEB2", "A123456789"]) {
      expect(BOARD_KEY_PATTERN.test(key)).toBe(true);
      expect(boardKeyProblem(key)).toBeUndefined();
    }
  });

  it("names what is wrong with an invalid key", () => {
    expect(boardKeyProblem("")).toMatch(/required/);
    expect(boardKeyProblem("2AB")).toMatch(/starts with a capital/);
    expect(boardKeyProblem("ash")).toMatch(/starts with a capital/);
    expect(boardKeyProblem("AS-H")).toMatch(/only capital letters and digits/);
    expect(boardKeyProblem("A")).toMatch(/at least 2/);
    expect(boardKeyProblem("ABCDEFGHIJK")).toMatch(/at most 10/);
  });
});
