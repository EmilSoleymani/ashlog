import { describe, expect, it } from "vitest";
import {
  AshlogError,
  createBoard,
  createIssue,
  createTestDatabase,
  DEFAULT_PERSON,
  listColumns,
  listIssueActivity,
  listIssues,
  moveIssue,
  READINESS,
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

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  const column = (category: string) => {
    const found = listColumns(db, "ASH").find((c) => c.category === category);
    if (!found) throw new Error(`no ${category} column`);
    return found.id;
  };
  return { db, column };
}

describe("readiness", () => {
  it("sets any of the four readiness values on an open issue, bumping the version", () => {
    const { db } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "Board view" });
    expect(READINESS).toEqual(["needs_triage", "needs_info", "ready_for_agent", "ready_for_human"]);
    let version = 1;
    for (const readiness of ["ready_for_agent", "needs_info", "ready_for_human", "needs_triage"]) {
      const issue = updateIssue(db, person, "ASH-1", { readiness: readiness as never });
      version += 1;
      expect(issue).toMatchObject({ readiness, version });
    }
  });

  it("refuses an unknown readiness", () => {
    const { db } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "x" });
    const err = errorOf(() => updateIssue(db, person, "ASH-1", { readiness: "ready" as never }));
    expect(err.code).toBe("validation_failed");
  });

  it("refuses a readiness change on a closed issue (Done or Canceled), but allows other edits", () => {
    const { db, column } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "Shipped" });
    createIssue(db, person, "ASH", { type: "task", title: "Dropped" });
    moveIssue(db, person, "ASH-1", { columnId: column("done") });
    moveIssue(db, person, "ASH-2", { columnId: column("canceled") });
    for (const key of ["ASH-1", "ASH-2"]) {
      const err = errorOf(() => updateIssue(db, person, key, { readiness: "ready_for_agent" }));
      expect(err.code).toBe("issue_closed");
      expect(err.status).toBe(409);
    }
    // Sending the readiness it already has is no change, so it is not refused.
    expect(updateIssue(db, person, "ASH-1", { readiness: "needs_triage" }).version).toBe(2);
    expect(updateIssue(db, person, "ASH-1", { title: "Shipped it" }).title).toBe("Shipped it");
  });

  it("lets a reopened issue change readiness again", () => {
    const { db, column } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "x" });
    moveIssue(db, person, "ASH-1", { columnId: column("done") });
    moveIssue(db, person, "ASH-1", { columnId: column("in_progress") });
    expect(updateIssue(db, person, "ASH-1", { readiness: "ready_for_human" }).readiness).toBe(
      "ready_for_human",
    );
  });

  it("filters the issue list by readiness", () => {
    const { db } = setup();
    for (const title of ["a", "b", "c"]) createIssue(db, person, "ASH", { type: "task", title });
    updateIssue(db, person, "ASH-2", { readiness: "ready_for_agent" });
    const keys = (readiness: (typeof READINESS)[number]) =>
      listIssues(db, "ASH", { readiness }).issues.map((i) => i.key);
    expect(keys("ready_for_agent")).toEqual(["ASH-2"]);
    expect(keys("needs_triage")).toEqual(["ASH-1", "ASH-3"]);
    expect(keys("ready_for_human")).toEqual([]);
  });

  it("records a readiness change in activity, and nothing for an unchanged one", () => {
    const { db } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "x" });
    updateIssue(db, person, "ASH-1", { readiness: "ready_for_agent" });
    updateIssue(db, person, "ASH-1", { readiness: "ready_for_agent" });
    const entries = listIssueActivity(db, "ASH-1").activity;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      action: "issue.updated",
      changes: { readiness: { from: "needs_triage", to: "ready_for_agent" } },
      actor: person,
    });
  });
});
