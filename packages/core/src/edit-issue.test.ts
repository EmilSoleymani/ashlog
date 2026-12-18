import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  claimNext,
  createBoard,
  createIssue,
  createLabel,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  editIssue,
  firstColumnId,
  getIssue,
  labelIssue,
  listColumns,
  listIssueActivity,
  startRun,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;

function errorOf(fn: () => unknown): AshlogError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

/** ASH-1 epic > ASH-2 and ASH-3; ASH-4 is a lone task. Labels ui and api. */
function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createIssue(db, person, "ASH", { type: "epic", title: "Epic" });
  createIssue(db, person, "ASH", {
    type: "task",
    title: "Two",
    parent: "ASH-1",
    columnId: firstColumnId(db, "ASH", "todo"),
  });
  createIssue(db, person, "ASH", { type: "task", title: "Three", parent: "ASH-1" });
  createIssue(db, person, "ASH", { type: "task", title: "Four" });
  createLabel(db, person, "ASH", { name: "ui" });
  createLabel(db, person, "ASH", { name: "api" });
  const column = (category: string) => {
    const found = listColumns(db, "ASH").find((c) => c.category === category);
    if (!found) throw new Error(`no ${category} column`);
    return found.id;
  };
  return { db, column };
}

describe("editIssue", () => {
  it("applies fields, column, parent and labels in one call", () => {
    const { db, column } = setup();
    labelIssue(db, person, "ASH-4", { label: "api" });
    const edited = editIssue(db, person, "ASH-4", {
      title: "Four, renamed",
      readiness: "ready_for_agent",
      modelTier: "light",
      columnId: column("in_progress"),
      parent: "ASH-1",
      addLabels: ["ui", "UI"],
      removeLabels: ["api"],
    });
    expect(edited).toMatchObject({
      title: "Four, renamed",
      readiness: "ready_for_agent",
      modelTier: "light",
      statusCategory: "in_progress",
      parentKey: "ASH-1",
      labels: ["ui"],
    });
    const actions = listIssueActivity(db, "ASH-4").activity.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "issue.updated",
        "issue.parent_changed",
        "issue.moved",
        "issue.labeled",
        "issue.unlabeled",
      ]),
    );
  });

  it("changes nothing when nothing is sent", () => {
    const { db } = setup();
    const before = getIssue(db, "ASH-4");
    expect(editIssue(db, person, "ASH-4", {})).toEqual(before);
  });

  it("moves within the issue's own column when only a position is sent", () => {
    const { db } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "Five" });
    const four = getIssue(db, "ASH-4");
    const moved = editIssue(db, person, "ASH-4", { position: { before: "ASH-5" } });
    expect(moved.columnId).toBe(four.columnId);
    expect(moved.rank > getIssue(db, "ASH-5").rank).toBe(true);
  });

  it("honours if_version, returning the current issue on a mismatch", () => {
    const { db } = setup();
    const { version } = getIssue(db, "ASH-4");
    const err = errorOf(() => editIssue(db, person, "ASH-4", { title: "x", if_version: 99 }));
    expect(err.code).toBe("conflict");
    expect(err.toBody()).toMatchObject({ current: { key: "ASH-4", version } });
    expect(editIssue(db, person, "ASH-4", { title: "ok", if_version: version }).title).toBe("ok");
  });

  it("undoes every change when a later one fails", () => {
    const { db } = setup();
    const before = getIssue(db, "ASH-4");
    const err = errorOf(() =>
      editIssue(db, person, "ASH-4", { title: "Renamed", parent: "ASH-1", addLabels: ["nope"] }),
    );
    expect(err.code).toBe("not_found");
    expect(getIssue(db, "ASH-4")).toEqual(before);
    expect(listIssueActivity(db, "ASH-4").activity.map((e) => e.action)).toEqual(["issue.created"]);
  });

  it("clears the parent before the type change, and sets it after", () => {
    const { db } = setup();
    expect(editIssue(db, person, "ASH-2", { type: "epic", parent: null })).toMatchObject({
      type: "epic",
      parentKey: null,
    });
    expect(editIssue(db, person, "ASH-2", { type: "story", parent: "ASH-1" })).toMatchObject({
      type: "story",
      parentKey: "ASH-1",
    });
  });

  it("refuses invalid input", () => {
    const { db } = setup();
    expect(errorOf(() => editIssue(db, person, "ASH-4", { title: "" })).code).toBe(
      "validation_failed",
    );
    expect(errorOf(() => editIssue(db, person, "ASH-4", { columnId: 999 })).code).toBe("not_found");
  });
});

describe("editIssue and the held-issue limit", () => {
  function agentSetup() {
    const s = setup();
    const { db } = s;
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    updateIssue(db, person, "ASH-2", { readiness: "ready_for_agent" });
    const loop: Actor = { kind: "agent", id: "night-loop" };
    const agent = {
      ...loop,
      runId: startRun(db, loop, { harness: "cc", host: "cloud", sessionLink: "https://s/1" }).id,
    };
    expect(claimNext(db, agent, { boards: ["ASH"] }).issue?.key).toBe("ASH-2");
    return { ...s, agent };
  }

  it("lets an agent edit its held issue", () => {
    const { db, agent, column } = agentSetup();
    const edited = editIssue(db, agent, "ASH-2", {
      title: "Held, renamed",
      columnId: column("in_review"),
      addLabels: ["ui"],
    });
    expect(edited).toMatchObject({ title: "Held, renamed", labels: ["ui"] });
  });

  it("refuses an agent edit of another issue, and of its held issue's readiness", () => {
    const { db, agent } = agentSetup();
    expect(errorOf(() => editIssue(db, agent, "ASH-3", { title: "x" })).code).toBe(
      "outside_held_issue",
    );
    const before = getIssue(db, "ASH-2");
    const err = errorOf(() =>
      editIssue(db, agent, "ASH-2", { parent: null, readiness: "needs_triage" }),
    );
    expect(err.code).toBe("outside_held_issue");
    expect(getIssue(db, "ASH-2")).toEqual(before);
  });
});
