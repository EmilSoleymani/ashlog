import { describe, expect, it } from "vitest";
import {
  type Actor,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  endRun,
  firstColumnId,
  getRoster,
  heartbeat,
  startRun,
  sweepRuns,
  updateBoard,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-10T10:00:00Z");
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };
const NIGHT: Actor = { kind: "agent", id: "night-loop" };
const DAY: Actor = { kind: "agent", id: "day-loop" };

/** Agents night-loop and day-loop, and board ASH with one Ready for agent issue. */
function setup() {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "day", agent: "day-loop" });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  createIssue(
    db,
    DEFAULT_PERSON,
    "ASH",
    { type: "task", title: "Build it", columnId: firstColumnId(db, "ASH", "todo") },
    t0,
  );
  updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" }, t0);
  const run = (agent: Actor, input: object = RUN): Actor => ({
    ...agent,
    runId: startRun(db, agent, { ...RUN, ...input }, t0).id,
  });
  const entry = (name: string, now = t0) => getRoster(db, now).agents.find((a) => a.agent === name);
  return { db, run, entry };
}

describe("roster", () => {
  it("lists every agent by name, with no run and no state before its first run", () => {
    const { db } = setup();
    expect(getRoster(db, t0)).toEqual({
      agents: [
        { agent: "day-loop", state: null, run: null, heldIssue: null },
        { agent: "night-loop", state: null, run: null, heldIssue: null },
      ],
    });
  });

  it("shows the latest run's harness, host, model and heartbeat once older runs ended", () => {
    const { db, run, entry } = setup();
    endRun(db, run(NIGHT, { host: "old-box" }), t0);
    const latest = run(NIGHT, { host: "mac", model: "claude-sonnet-5-5" });
    heartbeat(db, latest, at(5));
    expect(entry("night-loop", at(5))?.run).toMatchObject({
      id: latest.runId,
      harness: "Claude Code",
      host: "mac",
      model: "claude-sonnet-5-5",
      lastHeartbeatAt: at(5).toISOString(),
    });
  });

  it("is Idle for a live run holding nothing and Working for one holding an issue", () => {
    const { db, run, entry } = setup();
    const actor = run(NIGHT);
    expect(entry("night-loop")).toMatchObject({ state: "idle", heldIssue: null });
    claimNext(db, actor, { boards: ["ASH"] }, at(1));
    expect(entry("night-loop", at(1))).toMatchObject({
      state: "working",
      heldIssue: {
        key: "ASH-1",
        title: "Build it",
        modelTier: "standard",
        claimedAt: at(1).toISOString(),
      },
    });
  });

  it("shows the held issue's effective tier", () => {
    const { db, run, entry } = setup();
    updateBoard(db, DEFAULT_PERSON, "ASH", { defaultModelTier: "frontier" });
    claimNext(db, run(NIGHT), { boards: ["ASH"] }, t0);
    expect(entry("night-loop")?.heldIssue?.modelTier).toBe("frontier");
  });

  it("is Stale and Dead by the held issue's board times, before any sweep", () => {
    const { db, run, entry } = setup();
    updateBoard(db, DEFAULT_PERSON, "ASH", { staleAfterMinutes: 5, deadAfterMinutes: 30 });
    claimNext(db, run(NIGHT), { boards: ["ASH"] }, t0);
    expect(entry("night-loop", at(4))?.state).toBe("working");
    expect(entry("night-loop", at(5))?.state).toBe("stale");
    expect(entry("night-loop", at(30))).toMatchObject({
      state: "dead",
      heldIssue: { key: "ASH-1" },
    });
  });

  it("uses the default times for a run holding nothing", () => {
    const { run, entry } = setup();
    run(NIGHT);
    expect(entry("night-loop", at(59))?.state).toBe("idle");
    expect(entry("night-loop", at(60))?.state).toBe("stale");
    expect(entry("night-loop", at(720))?.state).toBe("dead");
  });

  it("is live again after a heartbeat clears a sweep's stale mark", () => {
    const { db, run, entry } = setup();
    const actor = run(NIGHT);
    sweepRuns(db, at(60));
    expect(entry("night-loop", at(60))?.state).toBe("stale");
    heartbeat(db, actor, at(61));
    expect(entry("night-loop", at(61))?.state).toBe("idle");
  });

  it("stays Dead once the sweep ends the run, which no longer holds the issue", () => {
    const { db, run, entry } = setup();
    claimNext(db, run(NIGHT), { boards: ["ASH"] }, t0);
    sweepRuns(db, at(720));
    expect(entry("night-loop", at(800))).toMatchObject({
      state: "dead",
      run: { endReason: "dead" },
      heldIssue: null,
    });
  });

  it("shows every live run of an agent, so a newer run cannot hide one holding an issue", () => {
    const { db, run } = setup();
    const first = run(NIGHT);
    claimNext(db, first, { boards: ["ASH"] }, t0);
    const second = run(NIGHT);
    run(DAY);
    endRun(db, run(DAY), t0);
    expect(getRoster(db, t0).agents).toMatchObject([
      { agent: "day-loop", state: "idle", run: { endedAt: null } },
      {
        agent: "night-loop",
        state: "working",
        run: { id: first.runId },
        heldIssue: { key: "ASH-1" },
      },
      { agent: "night-loop", state: "idle", run: { id: second.runId }, heldIssue: null },
    ]);
    expect(getRoster(db, t0).agents).toHaveLength(3);
  });

  it("has no state once the latest run ended itself", () => {
    const { db, run, entry } = setup();
    endRun(db, run(DAY), at(2));
    expect(entry("day-loop", at(3))).toMatchObject({
      state: null,
      run: { endReason: "end_run", endedAt: at(2).toISOString() },
      heldIssue: null,
    });
  });
});
