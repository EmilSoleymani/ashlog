import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { issues } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  addBlocker,
  addComment,
  archiveBoard,
  archiveIssue,
  claimIssue,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  type Database,
  DEFAULT_PERSON,
  endRun,
  firstColumnId,
  getIssue,
  listColumns,
  listIssueActivity,
  moveIssue,
  openDatabase,
  setParent,
  startRun,
  updateBoard,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-09T10:00:00Z");
const t1 = new Date("2026-12-09T11:00:00Z");
const t2 = new Date("2026-12-09T12:00:00Z");
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

/** A board ASH with `count` issues, all Ready for agent; ASH-1 ranks highest. */
function seed(db: Database, count: number, board = "ASH") {
  createBoard(db, DEFAULT_PERSON, { key: board, name: board }, t0);
  const columnId = firstColumnId(db, board, "todo");
  for (let i = 1; i <= count; i++) {
    createIssue(db, DEFAULT_PERSON, board, { type: "task", title: `Issue ${i}`, columnId }, t0);
    updateIssue(db, DEFAULT_PERSON, `${board}-${i}`, { readiness: "ready_for_agent" }, t0);
  }
}

function setup(count = 3) {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  seed(db, count);
  const run = (): Actor => ({
    kind: "agent",
    id: "night-loop",
    runId: startRun(db, { kind: "agent", id: "night-loop" }, RUN, t0).id,
  });
  const next = (actor: Actor, input: Parameters<typeof claimNext>[2] = { boards: ["ASH"] }) =>
    claimNext(db, actor, input, t1);
  return { db, run, next };
}

describe("claim next", () => {
  it("claims the highest-ranked pickable issue for the run and moves it to In progress", () => {
    const { db, run, next } = setup();
    const actor = run();
    const out = next(actor);
    expect(out.code).toBe("claimed");
    expect(out.issue).toMatchObject({
      key: "ASH-1",
      statusCategory: "in_progress",
      claim: { kind: "agent", id: "night-loop", runId: actor.runId, sessionLink: RUN.sessionLink },
    });
    const activity = listIssueActivity(db, "ASH-1").activity[0];
    expect(activity).toMatchObject({
      action: "issue.claimed",
      actor: { kind: "agent", id: "night-loop", runId: actor.runId },
    });
  });

  it("refuses a run that already holds a claim, and a run that has ended", () => {
    const { db, run, next } = setup();
    const actor = run();
    next(actor);
    expect(codeOf(() => next(actor))).toBe("run_holds_claim");
    endRun(db, actor, t1);
    expect(codeOf(() => next(actor))).toBe("run_required");
  });

  it("is for agents only", () => {
    const { next } = setup();
    expect(codeOf(() => next(DEFAULT_PERSON))).toBe("agent_only");
  });

  it("returns nothing_pickable with no issue when nothing qualifies", () => {
    const { run, next } = setup(1);
    next(run());
    const out = next(run());
    expect(out).toMatchObject({ code: "nothing_pickable", issue: null, comments: [] });
    expect(out.message).toContain("ASH");
  });

  it("skips every issue that is not pickable", () => {
    const { db, run, next } = setup(9);
    const col = (c: string) => listColumns(db, "ASH").find((x) => x.category === c)?.id ?? 0;
    updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_human" }, t0);
    moveIssue(db, DEFAULT_PERSON, "ASH-2", { columnId: col("backlog") }, t0);
    addBlocker(db, DEFAULT_PERSON, "ASH-3", { blocker: "ASH-9" }, t0);
    claimIssue(db, DEFAULT_PERSON, "ASH-4", t0);
    archiveIssue(db, DEFAULT_PERSON, "ASH-5", t0);
    updateIssue(db, DEFAULT_PERSON, "ASH-6", { type: "epic" }, t0);
    setParent(db, DEFAULT_PERSON, "ASH-8", { parent: "ASH-7" }, t0);
    // ASH-8 (child of 7) and ASH-9 remain; 8 ranks above 9.
    expect(next(run()).issue?.key).toBe("ASH-8");
    expect(next(run()).issue?.key).toBe("ASH-9");
    expect(next(run()).code).toBe("nothing_pickable");
    // Closing the child frees the parent; closing the blocker frees the blocked one.
    moveIssue(db, DEFAULT_PERSON, "ASH-8", { columnId: col("done") }, t0);
    moveIssue(db, DEFAULT_PERSON, "ASH-9", { columnId: col("canceled") }, t0);
    expect(next(run()).issue?.key).toBe("ASH-3");
    expect(next(run()).issue?.key).toBe("ASH-7");
  });

  it("skips the issues of an archived board", () => {
    const { db, run, next } = setup(1);
    archiveBoard(db, DEFAULT_PERSON, "ASH", t0);
    expect(next(run()).code).toBe("nothing_pickable");
  });

  it("without tiers, the highest rank across the named boards wins", () => {
    const { db, run, next } = setup(1);
    seed(db, 1, "OPS");
    const ops = getIssue(db, "OPS-1");
    db.update(issues).set({ rank: "zz" }).where(eq(issues.id, ops.id)).run();
    updateIssue(db, DEFAULT_PERSON, "OPS-1", { modelTier: "light" }, t0);
    expect(next(run(), { boards: ["ASH"] }).issue?.key).toBe("ASH-1");
    expect(next(run(), { boards: ["ash", "OPS"] }).issue?.key).toBe("OPS-1");
  });

  it("with tiers, filters with no fallback, then orders by tier, then rank", () => {
    const { db, run, next } = setup(4);
    updateIssue(db, DEFAULT_PERSON, "ASH-1", { modelTier: "light" }, t0);
    updateIssue(db, DEFAULT_PERSON, "ASH-3", { modelTier: "frontier" }, t0);
    updateBoard(db, DEFAULT_PERSON, "ASH", { defaultModelTier: "light" }, t0);
    // Effective tiers: 1 light, 2 light (board), 3 frontier, 4 light (board).
    expect(next(run(), { boards: ["ASH"], modelTiers: ["standard"] }).code).toBe(
      "nothing_pickable",
    );
    const both = { boards: ["ASH"], modelTiers: ["light", "frontier"] as const };
    expect(next(run(), { ...both, modelTiers: [...both.modelTiers] }).issue?.key).toBe("ASH-3");
    expect(next(run(), { ...both, modelTiers: [...both.modelTiers] }).issue?.key).toBe("ASH-1");
    expect(next(run(), { boards: ["ASH"], modelTiers: ["frontier"] }).code).toBe(
      "nothing_pickable",
    );
  });

  it("returns the comments made since the last done hand-back, marked new", () => {
    const { db, run, next } = setup(2);
    addComment(db, DEFAULT_PERSON, "ASH-1", { body: "old" }, t0);
    addComment(db, DEFAULT_PERSON, "ASH-1", { body: "before any hand-back" }, t0);
    const first = next(run());
    expect(first.comments.map((c) => [c.body, c.new])).toEqual([
      ["old", true],
      ["before any hand-back", true],
    ]);
    // Stands in for a done hand-back (#73), then a send-back to Todo.
    const id = getIssue(db, "ASH-2").id;
    db.update(issues).set({ doneHandedBackAt: t1.toISOString() }).where(eq(issues.id, id)).run();
    addComment(db, DEFAULT_PERSON, "ASH-2", { body: "seen" }, t0);
    addComment(db, DEFAULT_PERSON, "ASH-2", { body: "watch out" }, t2);
    const second = next(run());
    expect(second.issue?.key).toBe("ASH-2");
    expect(second.comments.map((c) => c.body)).toEqual(["watch out"]);
  });

  it("refuses bad input", () => {
    const { run, next } = setup();
    const actor = run();
    expect(codeOf(() => next(actor, { boards: [] }))).toBe("validation_failed");
    expect(codeOf(() => next(actor, { boards: ["NOPE"] }))).toBe("not_found");
    expect(codeOf(() => next(actor, { boards: ["ASH"], modelTiers: ["huge" as "light"] }))).toBe(
      "validation_failed",
    );
  });
});

describe("claim next under concurrency", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("many runs on separate connections at once: no issue claimed twice, no run holds two", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlog-claim-next-"));
    dirs.push(dir);
    const path = join(dir, "race.db");
    const { db, close } = openDatabase(path);
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
    seed(db, 3);
    const runIds = Array.from(
      { length: 8 },
      () => startRun(db, { kind: "agent", id: "night-loop" }, RUN, t0).id,
    );
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = runIds.map(
      (runId) =>
        new Worker(new URL("./claim-next.worker.ts", import.meta.url), {
          workerData: { path, agent: "night-loop", runId, start },
        }),
    );
    const results = workers.map(
      (w) =>
        new Promise<string[]>((resolve, reject) => {
          w.once("message", resolve);
          w.once("error", reject);
        }),
    );
    await new Promise((r) => setTimeout(r, 300));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const outcomes = await Promise.all(results);
    const claimedKeys = outcomes.map((o) => o[0]).filter((k) => k?.startsWith("ASH-"));
    expect(claimedKeys.sort()).toEqual(["ASH-1", "ASH-2", "ASH-3"]);
    for (const [first, second] of outcomes) {
      expect(second).toBe(first?.startsWith("ASH-") ? "run_holds_claim" : "nothing_pickable");
    }
    const held = db.select({ runId: issues.claimRunId }).from(issues).all();
    expect(new Set(held.map((h) => h.runId)).size).toBe(3);
    close();
  });
});
