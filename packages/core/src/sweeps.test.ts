import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runs } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  type Database,
  DEFAULT_PERSON,
  firstColumnId,
  getBoard,
  getIssue,
  heartbeat,
  listIssueActivity,
  requireRun,
  startRun,
  startSweeps,
  sweepRuns,
  updateBoard,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-10T10:00:00Z");
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };
const NIGHT: Actor = { kind: "agent", id: "night-loop" };

/** `t0` plus a number of minutes: the fake clock every sweep here reads. */
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

const runRow = (db: Database, actor: Actor) =>
  db
    .select()
    .from(runs)
    .where(eq(runs.id, actor.runId ?? 0))
    .get();
const staleAt = (db: Database, actor: Actor) => runRow(db, actor)?.staleAt;
const endReason = (db: Database, actor: Actor) => runRow(db, actor)?.endReason;

/** Board ASH with one Ready for agent issue; `claim` starts a run that claims it at t0. */
function setup() {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  createIssue(
    db,
    DEFAULT_PERSON,
    "ASH",
    { type: "task", title: "Build it", columnId: firstColumnId(db, "ASH", "todo") },
    t0,
  );
  updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" }, t0);
  const run = (): Actor => ({ ...NIGHT, runId: startRun(db, NIGHT, RUN, t0).id });
  const claim = (): Actor => {
    const actor = run();
    expect(claimNext(db, actor, { boards: ["ASH"] }, t0).code).toBe("claimed");
    return actor;
  };
  return { db, run, claim };
}

describe("board stale and dead times", () => {
  it("default to 1 hour and 12 hours, and a person can change them", () => {
    const { db } = setup();
    expect(getBoard(db, "ASH")).toMatchObject({ staleAfterMinutes: 60, deadAfterMinutes: 720 });
    const out = updateBoard(db, DEFAULT_PERSON, "ASH", {
      staleAfterMinutes: 5,
      deadAfterMinutes: 30,
    });
    expect(out).toMatchObject({ staleAfterMinutes: 5, deadAfterMinutes: 30 });
    expect(getBoard(db, "ASH")).toMatchObject({ staleAfterMinutes: 5, deadAfterMinutes: 30 });
  });

  it("refuse dead not longer than stale, counting the time already set", () => {
    const { db } = setup();
    const set = (input: { staleAfterMinutes?: number; deadAfterMinutes?: number }) =>
      codeOf(() => updateBoard(db, DEFAULT_PERSON, "ASH", input));
    expect(set({ staleAfterMinutes: 60, deadAfterMinutes: 60 })).toBe("validation_failed");
    expect(set({ staleAfterMinutes: 720 })).toBe("validation_failed");
    expect(set({ deadAfterMinutes: 30 })).toBe("validation_failed");
    expect(set({ staleAfterMinutes: 0 })).toBe("validation_failed");
    expect(set({ deadAfterMinutes: 1.5 })).toBe("validation_failed");
    expect(set({ deadAfterMinutes: 30 * 24 * 60 + 1 })).toBe("validation_failed");
    expect(getBoard(db, "ASH")).toMatchObject({ staleAfterMinutes: 60, deadAfterMinutes: 720 });
  });

  it("are set only by a person", () => {
    const { db, run } = setup();
    expect(codeOf(() => updateBoard(db, run(), "ASH", { staleAfterMinutes: 5 }))).toBe(
      "person_only",
    );
  });
});

describe("sweep", () => {
  it("marks a quiet run stale once, after its board's stale time", () => {
    const { db, claim } = setup();
    const actor = claim();
    expect(sweepRuns(db, at(59))).toEqual({ stale: [], dead: [] });
    expect(sweepRuns(db, at(60))).toEqual({ stale: [actor.runId], dead: [] });
    expect(sweepRuns(db, at(61))).toEqual({ stale: [], dead: [] });
    expect(staleAt(db, actor)).toBe(at(60).toISOString());
  });

  it("uses the settings of the board whose issue the run holds", () => {
    const { db, claim } = setup();
    updateBoard(db, DEFAULT_PERSON, "ASH", { staleAfterMinutes: 5, deadAfterMinutes: 10 });
    const actor = claim();
    expect(sweepRuns(db, at(5))).toEqual({ stale: [actor.runId], dead: [] });
    expect(sweepRuns(db, at(10))).toEqual({ stale: [], dead: [actor.runId] });
  });

  it("marks an idle run by the defaults, whatever the boards say", () => {
    const { db, run } = setup();
    updateBoard(db, DEFAULT_PERSON, "ASH", { staleAfterMinutes: 5, deadAfterMinutes: 10 });
    const idle = run();
    expect(sweepRuns(db, at(30))).toEqual({ stale: [], dead: [] });
    expect(sweepRuns(db, at(60))).toEqual({ stale: [idle.runId], dead: [] });
    expect(sweepRuns(db, at(720))).toEqual({ stale: [], dead: [idle.runId] });
    expect(codeOf(() => heartbeat(db, idle, at(721)))).toBe("run_required");
  });

  it("a heartbeat after stale returns the run to live and restarts both times", () => {
    const { db, claim } = setup();
    const actor = claim();
    sweepRuns(db, at(60));
    requireRun(db, NIGHT, actor.runId, at(90));
    expect(staleAt(db, actor)).toBeNull();
    expect(sweepRuns(db, at(149))).toEqual({ stale: [], dead: [] });
    expect(sweepRuns(db, at(150))).toEqual({ stale: [actor.runId], dead: [] });
    expect(heartbeat(db, actor, at(151)).staleAt).toBeNull();
    expect(sweepRuns(db, at(151 + 719)).dead).toEqual([]);
    expect(getIssue(db, "ASH-1").claim).toMatchObject({ runId: actor.runId });
  });

  it("ends a dead run and releases its claim as a send-back", () => {
    const { db, claim } = setup();
    const actor = claim();
    expect(sweepRuns(db, at(720))).toEqual({ stale: [], dead: [actor.runId] });
    const issue = getIssue(db, "ASH-1");
    expect(issue).toMatchObject({ claim: null, statusCategory: "todo" });
    expect(codeOf(() => heartbeat(db, actor, at(721)))).toBe("run_required");
    expect(endReason(db, actor)).toBe("dead");
    const sent = listIssueActivity(db, "ASH-1").activity.find(
      (a) => a.action === "issue.sent_back",
    );
    expect(sent).toMatchObject({
      actor: { kind: "agent", id: "night-loop", runId: actor.runId },
      changes: { outcome: { from: null, to: "run_dead" } },
      createdAt: at(720).toISOString(),
    });
    expect(sweepRuns(db, at(2000))).toEqual({ stale: [], dead: [] });
  });

  it("a second death in a row drops the issue to Needs triage", () => {
    const { db, claim } = setup();
    claim();
    sweepRuns(db, at(720));
    const later: Actor = { ...NIGHT, runId: startRun(db, NIGHT, RUN, at(800)).id };
    expect(claimNext(db, later, { boards: ["ASH"] }, at(800)).code).toBe("claimed");
    expect(sweepRuns(db, at(800 + 720)).dead).toEqual([later.runId]);
    expect(getIssue(db, "ASH-1")).toMatchObject({ claim: null, readiness: "needs_triage" });
  });
});

describe("startSweeps", () => {
  afterEach(() => vi.useRealTimers());

  it("sweeps on a timer with the given clock, keeps going after a failure, and stops", () => {
    vi.useFakeTimers();
    const { db, claim } = setup();
    const actor = claim();
    const errors: unknown[] = [];
    let now = at(0);
    let fail = true;
    const stop = startSweeps(db, {
      everyMs: 1000,
      clock: () => {
        if (fail) {
          fail = false;
          throw new Error("boom");
        }
        return now;
      },
      onError: (err) => errors.push(err),
    });
    vi.advanceTimersByTime(1000);
    expect(errors).toHaveLength(1);
    now = at(720);
    vi.advanceTimersByTime(1000);
    expect(getIssue(db, "ASH-1").claim).toBeNull();
    stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(codeOf(() => heartbeat(db, actor, at(721)))).toBe("run_required");
  });
});
