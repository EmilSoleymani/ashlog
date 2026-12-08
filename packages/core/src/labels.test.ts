import { describe, expect, it } from "vitest";
import {
  AshlogError,
  createBoard,
  createIssue,
  createLabel,
  createTestDatabase,
  DEFAULT_PERSON,
  getIssue,
  LABEL_COLORS,
  labelIssue,
  listBoardActivity,
  listIssueActivity,
  listIssues,
  listLabels,
  unlabelIssue,
  updateLabel,
} from "./index.ts";

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");

function errorOf(fn: () => unknown): AshlogError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  createBoard(db, person, { key: "GAME", name: "Game" }, t0);
  for (const title of ["One", "Two", "Three"])
    createIssue(db, person, "ASH", { type: "task", title });
  return db;
}

describe("labels", () => {
  it("creates labels with a colour, lists them by name, and records activity", () => {
    const db = setup();
    const bug = createLabel(db, person, "ash", { name: " bug ", color: "#FF0000" }, t1);
    expect(bug).toMatchObject({ name: "bug", color: "#ff0000", archivedAt: null });
    createLabel(db, person, "ASH", { name: "Area: UI" });
    expect(listLabels(db, "ASH").map((l) => l.name)).toEqual(["Area: UI", "bug"]);
    expect(listLabels(db, "GAME")).toEqual([]);
    const [entry] = listBoardActivity(db, "ASH").activity;
    expect(entry).toMatchObject({ action: "label.created", labelId: expect.any(Number) });
    expect(errorOf(() => createLabel(db, person, "ASH", { name: "x", color: "#12345" })).code).toBe(
      "validation_failed",
    );
  });

  it("takes a colour by name or hex code, and picks a random named colour by default", () => {
    const db = setup();
    expect(Object.keys(LABEL_COLORS)).toHaveLength(20);
    const color = (input: string) =>
      createLabel(db, person, "ASH", { name: input, color: input }).color;
    expect(color("Teal")).toBe(LABEL_COLORS.teal);
    expect(color("#ABCDEF")).toBe("#abcdef");
    expect(color("123abc")).toBe("#123abc");
    const first = createLabel(db, person, "ASH", { name: "a" }, t1, () => 0);
    const last = createLabel(db, person, "ASH", { name: "b" }, t1, () => 0.999);
    expect([first.color, last.color]).toEqual([LABEL_COLORS.red, LABEL_COLORS.brown]);
    expect(Object.values(LABEL_COLORS)).toContain(
      createLabel(db, person, "ASH", { name: "c" }).color,
    );
    expect(errorOf(() => createLabel(db, person, "ASH", { name: "d", color: "beige" })).code).toBe(
      "validation_failed",
    );
    const id = listLabels(db, "ASH")[0]?.id ?? 0;
    expect(updateLabel(db, person, "ASH", id, { color: "PINK" }).color).toBe(LABEL_COLORS.pink);
  });

  it("keeps names unique per board, ignoring case", () => {
    const db = setup();
    createLabel(db, person, "ASH", { name: "Bug" });
    expect(errorOf(() => createLabel(db, person, "ASH", { name: "bUG" })).code).toBe(
      "label_name_taken",
    );
    expect(createLabel(db, person, "GAME", { name: "bug" }).name).toBe("bug");
    const ui = createLabel(db, person, "ASH", { name: "ui" });
    expect(errorOf(() => updateLabel(db, person, "ASH", ui.id, { name: "BUG" })).code).toBe(
      "label_name_taken",
    );
    expect(updateLabel(db, person, "ASH", ui.id, { name: "UI" }).name).toBe("UI");
  });

  it("renames, recolours, archives and restores a label", () => {
    const db = setup();
    const label = createLabel(db, person, "ASH", { name: "bug" });
    const renamed = updateLabel(db, person, "ASH", label.id, { name: "defect", color: "#00ff00" });
    expect(renamed).toMatchObject({ name: "defect", color: "#00ff00" });
    const archived = updateLabel(db, person, "ASH", label.id, { archived: true }, t1);
    expect(archived.archivedAt).toBe(t1.toISOString());
    expect(listBoardActivity(db, "ASH").activity[0]).toMatchObject({
      action: "label.updated",
      changes: { archivedAt: { from: null, to: t1.toISOString() } },
    });
    expect(updateLabel(db, person, "ASH", label.id, { archived: false }).archivedAt).toBeNull();
    expect(errorOf(() => updateLabel(db, person, "GAME", label.id, { name: "x" })).code).toBe(
      "not_found",
    );
  });

  it("attaches and detaches labels by name or id, bumping the issue's version", () => {
    const db = setup();
    createLabel(db, person, "ASH", { name: "ui" });
    const bug = createLabel(db, person, "ASH", { name: "Bug" });
    const issue = labelIssue(db, person, "ASH-1", { label: "BUG" }, t1);
    expect(issue).toMatchObject({ labels: ["Bug"], version: 2, updatedAt: t1.toISOString() });
    expect(labelIssue(db, person, "ASH-1", { label: "ui" }).labels).toEqual(["Bug", "ui"]);
    expect(labelIssue(db, person, "ASH-1", { label: bug.id }).version).toBe(3);
    expect(unlabelIssue(db, person, "ASH-1", String(bug.id)).labels).toEqual(["ui"]);
    expect(unlabelIssue(db, person, "ASH-1", "bug").version).toBe(4);
    expect(getIssue(db, "ASH-2").labels).toEqual([]);
    expect(errorOf(() => labelIssue(db, person, "ASH-1", { label: "nope" })).code).toBe(
      "not_found",
    );
  });

  it("refuses a label from another board", () => {
    const db = setup();
    const other = createLabel(db, person, "GAME", { name: "art" });
    expect(errorOf(() => labelIssue(db, person, "ASH-1", { label: other.id })).code).toBe(
      "label_other_board",
    );
    expect(errorOf(() => labelIssue(db, person, "ASH-1", { label: "art" })).code).toBe("not_found");
  });

  it("keeps archived labels on issues but refuses to attach them anew", () => {
    const db = setup();
    const old = createLabel(db, person, "ASH", { name: "old" });
    labelIssue(db, person, "ASH-1", { label: "old" });
    updateLabel(db, person, "ASH", old.id, { archived: true });
    expect(getIssue(db, "ASH-1").labels).toEqual(["old"]);
    expect(errorOf(() => labelIssue(db, person, "ASH-2", { label: "old" })).code).toBe(
      "label_archived",
    );
    expect(unlabelIssue(db, person, "ASH-1", "old").labels).toEqual([]);
  });

  it("records label changes on issues in activity", () => {
    const db = setup();
    const ui = createLabel(db, person, "ASH", { name: "ui" });
    labelIssue(db, person, "ASH-1", { label: "ui" });
    unlabelIssue(db, person, "ASH-1", "ui");
    const entries = listIssueActivity(db, "ASH-1").activity;
    expect(entries.slice(0, 2)).toMatchObject([
      { action: "issue.unlabeled", labelId: ui.id, changes: { label: { from: "ui", to: null } } },
      { action: "issue.labeled", labelId: ui.id, changes: { label: { from: null, to: "ui" } } },
    ]);
  });

  it("filters the issue list by every given label", () => {
    const db = setup();
    createLabel(db, person, "ASH", { name: "bug" });
    createLabel(db, person, "ASH", { name: "ui" });
    labelIssue(db, person, "ASH-1", { label: "bug" });
    labelIssue(db, person, "ASH-2", { label: "bug" });
    labelIssue(db, person, "ASH-2", { label: "ui" });
    const keys = (label: string | string[]) =>
      listIssues(db, "ASH", { label }).issues.map((i) => i.key);
    expect(keys("BUG")).toEqual(["ASH-1", "ASH-2"]);
    expect(keys(["bug", "ui"])).toEqual(["ASH-2"]);
    const any = listIssues(db, "ASH", { label: ["ui", "bug"], labelMatch: "any" });
    expect(any.issues.map((i) => i.key)).toEqual(["ASH-1", "ASH-2"]);
    expect(listIssues(db, "ASH", { label: "ui", detail: "full" }).issues[0]).toMatchObject({
      labels: ["bug", "ui"],
    });
    expect(errorOf(() => listIssues(db, "ASH", { label: "nope" })).code).toBe("validation_failed");
  });
});
