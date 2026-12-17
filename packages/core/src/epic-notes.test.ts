import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  addEpicNote,
  claimNext,
  countWords,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  EPIC_NOTE_PAGE_SIZE,
  editEpicNote,
  firstColumnId,
  listEpicNotes,
  listIssueActivity,
  setParent,
  startRun,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;
const other: Actor = { kind: "person", id: "someone-else" };
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");
const t2 = new Date("2026-12-08T12:00:00Z");

function errorOf(fn: () => unknown): AshlogError | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  return undefined;
}

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  createBoard(db, person, { key: "GAME", name: "Game" }, t0);
  createIssue(db, person, "ASH", { type: "epic", title: "Core" }, t0); // ASH-1
  createIssue(
    db,
    person,
    "ASH",
    { type: "task", title: "A task", columnId: firstColumnId(db, "ASH", "todo") },
    t0,
  ); // ASH-2
  createIssue(db, person, "GAME", { type: "bug", title: "Crash" }, t0); // GAME-1
  return db;
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

describe("epic notes", () => {
  it("carries the harness and session link of the agent run that wrote it", () => {
    const db = setup();
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    setParent(db, person, "ASH-2", { parent: "ASH-1" }, t0);
    updateIssue(db, person, "ASH-2", { readiness: "ready_for_agent" }, t0);
    const agent = { kind: "agent" as const, id: "night-loop" };
    const run = startRun(
      db,
      agent,
      { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" },
      t1,
    );
    const actor: Actor = { ...agent, runId: run.id };
    claimNext(db, actor, { boards: ["ASH"] }, t1);
    const note = addEpicNote(db, actor, "ASH-1", { kind: "learning", title: "L", body: "b" }, t1);
    expect(note).toMatchObject({ harness: "Claude Code", sessionLink: "https://s/1" });
    const edited = editEpicNote(db, actor, "ASH-1", note.id, { body: "c" }, t2);
    expect(edited).toMatchObject({ harness: "Claude Code", sessionLink: "https://s/1" });
    expect(listEpicNotes(db, "ASH-1").notes[0]).toMatchObject({
      actor: agent,
      harness: "Claude Code",
      sessionLink: "https://s/1",
    });
  });

  it("adds each of the four kinds with its author, time, defaults and related issues", () => {
    const db = setup();
    const decision = addEpicNote(
      db,
      person,
      "ash-1",
      {
        kind: "decision",
        title: "SQLite",
        what: "Use SQLite",
        why: "One file",
        relatedIssues: ["GAME-1", "ASH-2", "ash-2"],
      },
      t1,
    );
    expect(decision).toEqual({
      id: expect.any(Number),
      kind: "decision",
      epicKey: "ASH-1",
      title: "SQLite",
      what: "Use SQLite",
      why: "One file",
      alternatives: null,
      state: "proposed",
      relatedIssues: ["ASH-2", "GAME-1"],
      actor: person,
      harness: null,
      sessionLink: null,
      createdAt: t1.toISOString(),
      editedAt: null,
    });
    const risk = addEpicNote(db, other, "ASH-1", {
      kind: "risk",
      title: "Lock-in",
      what: "Drizzle RC changes",
      likelihood: "medium",
      impact: "high",
    });
    expect(risk).toMatchObject({
      kind: "risk",
      mitigation: "",
      state: "open",
      actor: other,
      relatedIssues: [],
    });
    const learning = addEpicNote(db, person, "ASH-1", {
      kind: "learning",
      title: "Tip",
      body: "# Use `pnpm`",
    });
    expect(learning).toMatchObject({ kind: "learning", body: "# Use `pnpm`" });
    const update = addEpicNote(db, person, "ASH-1", {
      kind: "update",
      body: "Going well",
      health: "on_track",
    });
    expect(update).toMatchObject({ kind: "update", health: "on_track" });
    expect(update).not.toHaveProperty("title");
  });

  it("adds notes only to epics", () => {
    const db = setup();
    const err = errorOf(() =>
      addEpicNote(db, person, "ASH-2", { kind: "learning", title: "x", body: "y" }),
    );
    expect(err?.code).toBe("not_an_epic");
    expect(errorOf(() => listEpicNotes(db, "ASH-2"))?.code).toBe("not_an_epic");
    expect(errorOf(() => listEpicNotes(db, "ASH-9"))?.code).toBe("not_found");
  });

  it("validates each kind's own fields and states", () => {
    const db = setup();
    const bad = [
      { kind: "decision", title: "t", what: "w", why: "y", state: "open" },
      { kind: "decision", title: " ", what: "w", why: "y" },
      { kind: "risk", title: "t", what: "w", likelihood: "huge", impact: "low" },
      { kind: "risk", title: "t", what: "w", likelihood: "low", impact: "low", state: "decided" },
      { kind: "learning", title: "t" },
      { kind: "update", body: "b", health: "great" },
      { kind: "update", body: "b" },
      { kind: "wiki", title: "t" },
    ];
    for (const input of bad) {
      // @ts-expect-error deliberately invalid input
      expect(errorOf(() => addEpicNote(db, person, "ASH-1", input))?.code).toBe(
        "validation_failed",
      );
    }
    expect(
      errorOf(() =>
        addEpicNote(db, person, "ASH-1", {
          kind: "learning",
          title: "t",
          body: "b",
          relatedIssues: ["ASH-9"],
        }),
      )?.code,
    ).toBe("not_found");
    expect(listEpicNotes(db, "ASH-1").notes).toEqual([]);
  });

  it("refuses an Update over 250 words with the count", () => {
    const db = setup();
    expect(countWords("  one\ttwo\n\nthree  ")).toBe(3);
    addEpicNote(db, person, "ASH-1", { kind: "update", body: words(250), health: "at_risk" });
    const err = errorOf(() =>
      addEpicNote(db, person, "ASH-1", { kind: "update", body: words(263), health: "at_risk" }),
    );
    expect(err?.code).toBe("update_too_long");
    expect(err?.message).toContain("263 words");
    const [update] = listEpicNotes(db, "ASH-1").notes;
    const onEdit = errorOf(() =>
      editEpicNote(db, person, "ASH-1", update?.id ?? 0, { body: words(251) }),
    );
    expect(onEdit?.code).toBe("update_too_long");
    expect(onEdit?.message).toContain("251 words");
  });

  it("lists an epic's notes newest first, filtered by kind, a page at a time", () => {
    const db = setup();
    addEpicNote(db, person, "ASH-1", { kind: "learning", title: "L1", body: "b" });
    addEpicNote(db, person, "ASH-1", { kind: "update", body: "U1", health: "on_track" });
    addEpicNote(db, person, "ASH-1", { kind: "learning", title: "L2", body: "b" });
    const all = listEpicNotes(db, "ASH-1").notes.map((n) => n.kind);
    expect(all).toEqual(["learning", "update", "learning"]);
    const learnings = listEpicNotes(db, "ASH-1", { kind: "learning" }).notes;
    expect(learnings.map((n) => ("title" in n ? n.title : ""))).toEqual(["L2", "L1"]);
    for (let i = 0; i < EPIC_NOTE_PAGE_SIZE; i++) {
      addEpicNote(db, person, "ASH-1", { kind: "update", body: `u${i}`, health: "on_track" });
    }
    const first = listEpicNotes(db, "ASH-1", { kind: "update" });
    expect(first.notes).toHaveLength(EPIC_NOTE_PAGE_SIZE);
    const second = listEpicNotes(db, "ASH-1", { kind: "update", cursor: first.nextCursor ?? "" });
    expect(second.notes.map((n) => ("body" in n ? n.body : ""))).toEqual(["U1"]);
    expect(second.nextCursor).toBeNull();
    // @ts-expect-error deliberately invalid kind
    expect(errorOf(() => listEpicNotes(db, "ASH-1", { kind: "wiki" }))?.code).toBe(
      "validation_failed",
    );
    expect(errorOf(() => listEpicNotes(db, "ASH-1", { cursor: "x" }))?.code).toBe(
      "validation_failed",
    );
  });

  it("edits a note's own fields and related issues, keeping its kind", () => {
    const db = setup();
    const { id } = addEpicNote(db, person, "ASH-1", {
      kind: "decision",
      title: "SQLite",
      what: "Use SQLite",
      why: "One file",
      relatedIssues: ["ASH-2"],
    });
    const edited = editEpicNote(
      db,
      other,
      "ASH-1",
      id,
      { state: "decided", relatedIssues: ["GAME-1"] },
      t2,
    );
    expect(edited).toMatchObject({
      id,
      kind: "decision",
      state: "decided",
      what: "Use SQLite",
      relatedIssues: ["GAME-1"],
      actor: person,
      editedAt: t2.toISOString(),
    });
    expect(editEpicNote(db, person, "ASH-1", id, { state: "decided" }).editedAt).toBe(
      t2.toISOString(),
    );
    expect(errorOf(() => editEpicNote(db, person, "ASH-1", id, { state: "mitigated" }))?.code).toBe(
      "validation_failed",
    );
    const stray = errorOf(() => editEpicNote(db, person, "ASH-1", id, { health: "on_track" }));
    expect(stray?.message).toContain("a decision has no health");
    expect(errorOf(() => editEpicNote(db, person, "ASH-1", 999, { title: "x" }))?.code).toBe(
      "not_found",
    );
  });

  it("records note changes in the epic's activity", () => {
    const db = setup();
    const { id } = addEpicNote(
      db,
      person,
      "ASH-1",
      { kind: "update", body: "Started", health: "on_track" },
      t1,
    );
    editEpicNote(db, person, "ASH-1", id, { health: "at_risk" }, t2);
    const [edited, added] = listIssueActivity(db, "ASH-1").activity;
    expect(edited).toMatchObject({
      action: "epic_note.edited",
      noteId: id,
      issueKey: "ASH-1",
      changes: { health: { from: "on_track", to: "at_risk" } },
    });
    expect(Object.keys(edited?.changes ?? {})).toEqual(["health"]);
    expect(added).toMatchObject({
      action: "epic_note.added",
      noteId: id,
      changes: { kind: { from: null, to: "update" }, body: { from: null, to: "Started" } },
    });
  });
});
