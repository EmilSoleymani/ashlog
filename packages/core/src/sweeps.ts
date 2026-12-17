import { eq, isNull } from "drizzle-orm";
import { sendBack } from "./claims.ts";
import type { Database } from "./db/index.ts";
import { agents, boards, issues, runs } from "./db/schema.ts";
import { getIssue } from "./issues.ts";
import { publishChange, RUN_CHANGED } from "./live.ts";
import type { Notifier } from "./notifications.ts";

/** Quiet times of a run that holds no issue (CONTEXT.md: Heartbeat). */
export const DEFAULT_STALE_AFTER_MINUTES = 60;
export const DEFAULT_DEAD_AFTER_MINUTES = 720;

/** How often the server sweeps: often enough that a minute-long setting is felt. */
export const SWEEP_EVERY_MS = 60_000;

export interface SweepResult {
  /** Runs the sweep marked stale this time. */
  stale: number[];
  /** Runs the sweep found dead and ended this time, releasing any claim they held. */
  dead: number[];
}

const MINUTE = 60_000;

/**
 * How a live run stands by its quiet time alone: past the dead time it is dead,
 * past the stale time stale, else live. A null setting takes the default.
 */
export function quietState(
  lastHeartbeatAt: string,
  staleAfterMinutes: number | null,
  deadAfterMinutes: number | null,
  now: Date,
): "live" | "stale" | "dead" {
  const quiet = now.getTime() - Date.parse(lastHeartbeatAt);
  if (quiet >= (deadAfterMinutes ?? DEFAULT_DEAD_AFTER_MINUTES) * MINUTE) return "dead";
  if (quiet >= (staleAfterMinutes ?? DEFAULT_STALE_AFTER_MINUTES) * MINUTE) return "stale";
  return "live";
}

/**
 * Checks every live run against the stale and dead times of the board whose
 * issue it holds, or the defaults when it holds none. A run quiet past its
 * stale time is marked stale once; one quiet past its dead time is ended, and
 * the issue it held is sent back (CONTEXT.md: Send-back). Both times run from
 * the last heartbeat, so a call in between makes the run live again. A run
 * holding an issue is reported to that board's channels, once when stale and
 * once when dead; a run holding nothing is idle and reported nowhere.
 */
export function sweepRuns(db: Database, now = new Date(), notifier?: Notifier): SweepResult {
  const result: SweepResult = { stale: [], dead: [] };
  const at = now.toISOString();
  const live = db
    .select({
      id: runs.id,
      agent: agents.name,
      lastHeartbeatAt: runs.lastHeartbeatAt,
      staleAt: runs.staleAt,
      issueId: issues.id,
      staleAfter: boards.staleAfterMinutes,
      deadAfter: boards.deadAfterMinutes,
    })
    .from(runs)
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .leftJoin(issues, eq(issues.claimRunId, runs.id))
    .leftJoin(boards, eq(boards.id, issues.boardId))
    .where(isNull(runs.endedAt))
    .all();
  for (const run of live) {
    const state = quietState(run.lastHeartbeatAt, run.staleAfter, run.deadAfter, now);
    if (state === "dead") {
      db.transaction(() => {
        if (run.issueId !== null) {
          const actor = { kind: "agent" as const, id: run.agent, runId: run.id };
          sendBack(db, actor, getIssue(db, run.issueId), at, {
            outcome: { from: null, to: "run_dead" },
          });
        }
        db.update(runs)
          .set({ endedAt: at, endReason: "dead", staleAt: run.staleAt ?? at })
          .where(eq(runs.id, run.id))
          .run();
      });
      result.dead.push(run.id);
      if (run.issueId !== null) {
        notifier?.notify({ event: "run_dead", issueId: run.issueId, runId: run.id });
      }
    } else if (state === "stale" && run.staleAt === null) {
      db.update(runs).set({ staleAt: at }).where(eq(runs.id, run.id)).run();
      result.stale.push(run.id);
      if (run.issueId !== null) {
        notifier?.notify({ event: "run_stale", issueId: run.issueId, runId: run.id });
      }
    }
  }
  if (result.stale.length > 0 || result.dead.length > 0) publishChange(db, RUN_CHANGED);
  return result;
}

/**
 * Sweeps every `everyMs` inside the server process (ADR 0011: background
 * timers). A failed sweep is reported and the next one still runs. Returns a
 * function that stops it.
 */
export function startSweeps(
  db: Database,
  {
    everyMs = SWEEP_EVERY_MS,
    clock = () => new Date(),
    onError = (err: unknown) => console.error("Run sweep failed:", err),
    notifier,
  }: {
    everyMs?: number;
    clock?: () => Date;
    onError?: (err: unknown) => void;
    notifier?: Notifier;
  } = {},
): () => void {
  const timer = setInterval(() => {
    try {
      sweepRuns(db, clock(), notifier);
    } catch (err) {
      onError(err);
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
