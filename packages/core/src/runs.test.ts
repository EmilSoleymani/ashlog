import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  addComment,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  endRun,
  heartbeat,
  listComments,
  listIssueActivity,
  requireRun,
  startRun,
} from "./index.ts";

const t0 = new Date("2026-12-09T10:00:00Z");
const t1 = new Date("2026-12-09T11:00:00Z");
const t2 = new Date("2026-12-09T12:00:00Z");
const loop: Actor = { kind: "agent", id: "night-loop" };
const other: Actor = { kind: "agent", id: "day-loop" };
const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://claude.ai/s/1" };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

function hintOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.hint;
    throw err;
  }
  return "";
}

function setup() {
  const db = createTestDatabase();
  for (const agent of ["night-loop", "day-loop"]) {
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: agent, agent });
  }
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "One" }, t0);
  return db;
}

describe("runs", () => {
  it("start_run makes a new server id each time and records what the run says", () => {
    const db = setup();
    const run = startRun(db, loop, { ...start, model: "sonnet" }, t0);
    expect(run).toEqual({
      id: expect.any(Number),
      agent: "night-loop",
      ...start,
      model: "sonnet",
      startedAt: t0.toISOString(),
      lastHeartbeatAt: t0.toISOString(),
      endedAt: null,
      staleAt: null,
      endReason: null,
    });
    expect(startRun(db, loop, start).id).not.toBe(run.id);
    expect(startRun(db, loop, start).model).toBeNull();
  });

  it("start_run refuses a caller-chosen id, missing fields and a person", () => {
    const db = setup();
    expect(codeOf(() => startRun(db, loop, { ...start, id: 99 } as typeof start))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => startRun(db, loop, { ...start, host: " " }))).toBe("validation_failed");
    expect(codeOf(() => startRun(db, DEFAULT_PERSON, start))).toBe("agent_only");
  });

  it("an agent's call needs a live run of its own, and the hint says to call start_run", () => {
    const db = setup();
    const mine = startRun(db, loop, start, t0);
    const theirs = startRun(db, other, start, t0);
    for (const runId of [undefined, "", "abc", "999", theirs.id]) {
      expect(codeOf(() => requireRun(db, loop, runId))).toBe("run_required");
      expect(hintOf(() => requireRun(db, loop, runId))).toContain("start_run");
    }
    expect(requireRun(db, loop, String(mine.id))).toEqual({ ...loop, runId: mine.id });
    endRun(db, { ...loop, runId: mine.id });
    expect(codeOf(() => requireRun(db, loop, mine.id))).toBe("run_required");
  });

  it("a person needs no run, and a run id they send is ignored", () => {
    const db = setup();
    expect(requireRun(db, DEFAULT_PERSON, undefined)).toEqual(DEFAULT_PERSON);
    expect(requireRun(db, DEFAULT_PERSON, "7")).toEqual(DEFAULT_PERSON);
  });

  it("any call carrying the run moves its heartbeat, and so does the explicit one", () => {
    const db = setup();
    const run = startRun(db, loop, start, t0);
    const actor = requireRun(db, loop, run.id, t1);
    expect(heartbeat(db, actor, t1).lastHeartbeatAt).toBe(t1.toISOString());
    expect(heartbeat(db, actor, t2).lastHeartbeatAt).toBe(t2.toISOString());
    expect(codeOf(() => heartbeat(db, DEFAULT_PERSON))).toBe("agent_only");
    expect(codeOf(() => heartbeat(db, loop))).toBe("run_required");
  });

  it("end_run ends the run, and only the run's own agent can end it", () => {
    const db = setup();
    const run = startRun(db, loop, start, t0);
    expect(codeOf(() => endRun(db, { ...other, runId: run.id }))).toBe("run_required");
    expect(endRun(db, { ...loop, runId: run.id }, t1).endedAt).toBe(t1.toISOString());
    expect(codeOf(() => endRun(db, { ...loop, runId: run.id }))).toBe("run_required");
  });

  it("agent comments and activity record the agent and run; comments show the session link", () => {
    const db = setup();
    const run = startRun(db, loop, start, t0);
    const actor = requireRun(db, loop, run.id);
    const comment = addComment(db, actor, "ASH-1", { body: "on it" });
    expect(comment).toMatchObject({
      actor: { ...loop, runId: run.id },
      sessionLink: start.sessionLink,
    });
    addComment(db, DEFAULT_PERSON, "ASH-1", { body: "thanks" });
    expect(listComments(db, "ASH-1").comments.map((c) => [c.actor, c.sessionLink])).toEqual([
      [{ ...loop, runId: run.id }, start.sessionLink],
      [DEFAULT_PERSON, null],
    ]);
    const [personEntry, agentEntry] = listIssueActivity(db, "ASH-1").activity;
    expect(agentEntry?.actor).toEqual({ ...loop, runId: run.id });
    expect(personEntry?.actor).toEqual(DEFAULT_PERSON);
  });
});
