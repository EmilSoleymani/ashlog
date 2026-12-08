import { describe, expect, it } from "vitest";
import {
  AshlogError,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  getBoard,
  getIssue,
  listBoardActivity,
  listIssueActivity,
  listIssues,
  MODEL_TIERS,
  setParent,
  updateBoard,
  updateIssue,
} from "./index.ts";

function errorOf(fn: () => unknown): AshlogError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

const person = DEFAULT_PERSON;

/** ASH-1 epic > ASH-2 story > ASH-3 task, plus ASH-4, a task on its own. */
function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createIssue(db, person, "ASH", { type: "epic", title: "Epic" });
  createIssue(db, person, "ASH", { type: "story", title: "Story" });
  createIssue(db, person, "ASH", { type: "task", title: "Sub-issue" });
  createIssue(db, person, "ASH", { type: "task", title: "Loose" });
  setParent(db, person, "ASH-2", { parent: "ASH-1" });
  setParent(db, person, "ASH-3", { parent: "ASH-2" });
  return db;
}

const tier = (db: ReturnType<typeof setup>, key: string) => {
  const { modelTier, modelTierSource } = getIssue(db, key);
  return { modelTier, modelTierSource };
};

describe("model tiers", () => {
  it("has three fixed tiers, and boards default to Standard", () => {
    const db = setup();
    expect(MODEL_TIERS).toEqual(["frontier", "standard", "light"]);
    expect(getBoard(db, "ASH").defaultModelTier).toBe("standard");
    expect(tier(db, "ASH-4")).toEqual({ modelTier: "standard", modelTierSource: "board_default" });
  });

  it("sets and clears a tier on an issue, bumping the version", () => {
    const db = setup();
    const set = updateIssue(db, person, "ASH-4", { modelTier: "light" });
    expect(set).toMatchObject({ modelTier: "light", modelTierSource: "set", version: 2 });
    const cleared = updateIssue(db, person, "ASH-4", { modelTier: null });
    expect(cleared).toMatchObject({
      modelTier: "standard",
      modelTierSource: "board_default",
      version: 3,
    });
    // Clearing a tier that is not set is no change.
    expect(updateIssue(db, person, "ASH-4", { modelTier: null }).version).toBe(3);
  });

  it("refuses an unknown tier", () => {
    const db = setup();
    const err = errorOf(() => updateIssue(db, person, "ASH-4", { modelTier: "opus" as never }));
    expect(err.code).toBe("validation_failed");
    const board = errorOf(() =>
      updateBoard(db, person, "ASH", { defaultModelTier: "huge" as never }),
    );
    expect(board.code).toBe("validation_failed");
  });

  it("resolves the issue's own tier, then its parent chain, then the board default", () => {
    const db = setup();
    updateIssue(db, person, "ASH-1", { modelTier: "frontier" });
    expect(tier(db, "ASH-1")).toEqual({ modelTier: "frontier", modelTierSource: "set" });
    expect(tier(db, "ASH-2")).toEqual({ modelTier: "frontier", modelTierSource: "inherited" });
    expect(tier(db, "ASH-3")).toEqual({ modelTier: "frontier", modelTierSource: "inherited" });

    // The nearest tier in the chain wins.
    updateIssue(db, person, "ASH-2", { modelTier: "light" });
    expect(tier(db, "ASH-3")).toEqual({ modelTier: "light", modelTierSource: "inherited" });
    updateIssue(db, person, "ASH-3", { modelTier: "standard" });
    expect(tier(db, "ASH-3")).toEqual({ modelTier: "standard", modelTierSource: "set" });

    // With the chain cleared, the board default applies.
    for (const key of ["ASH-1", "ASH-2", "ASH-3"]) {
      updateIssue(db, person, key, { modelTier: null });
    }
    updateBoard(db, person, "ASH", { defaultModelTier: "light" });
    for (const key of ["ASH-1", "ASH-2", "ASH-3", "ASH-4"]) {
      expect(tier(db, key)).toEqual({ modelTier: "light", modelTierSource: "board_default" });
    }
  });

  it("follows the new parent when an issue moves", () => {
    const db = setup();
    updateIssue(db, person, "ASH-4", { type: "story" });
    updateIssue(db, person, "ASH-4", { modelTier: "light" });
    setParent(db, person, "ASH-3", { parent: "ASH-4" });
    expect(tier(db, "ASH-3")).toEqual({ modelTier: "light", modelTierSource: "inherited" });
    setParent(db, person, "ASH-3", { parent: null });
    expect(tier(db, "ASH-3")).toEqual({ modelTier: "standard", modelTierSource: "board_default" });
  });

  it("filters the issue list by effective tier", () => {
    const db = setup();
    updateIssue(db, person, "ASH-2", { modelTier: "frontier" });
    updateIssue(db, person, "ASH-4", { modelTier: "light" });
    const keys = (modelTier: (typeof MODEL_TIERS)[number]) =>
      listIssues(db, "ASH", { modelTier }).issues.map((i) => i.key);
    expect(keys("frontier")).toEqual(["ASH-2", "ASH-3"]);
    expect(keys("light")).toEqual(["ASH-4"]);
    expect(keys("standard")).toEqual(["ASH-1"]);
    updateBoard(db, person, "ASH", { defaultModelTier: "light" });
    expect(keys("light")).toEqual(["ASH-1", "ASH-4"]);
  });

  it("records issue tier changes and board default changes in activity", () => {
    const db = setup();
    updateIssue(db, person, "ASH-4", { modelTier: "frontier" });
    updateIssue(db, person, "ASH-4", { modelTier: null });
    const entries = listIssueActivity(db, "ASH-4").activity;
    expect(entries[0]).toMatchObject({
      action: "issue.updated",
      changes: { modelTier: { from: "frontier", to: null } },
    });
    expect(entries[1]).toMatchObject({
      action: "issue.updated",
      changes: { modelTier: { from: null, to: "frontier" } },
    });

    updateBoard(db, person, "ASH", { defaultModelTier: "frontier" });
    updateBoard(db, person, "ASH", { defaultModelTier: "frontier" });
    const board = listBoardActivity(db, "ASH").activity.filter((a) => a.action === "board.updated");
    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject({
      changes: { defaultModelTier: { from: "standard", to: "frontier" } },
    });
  });
});
