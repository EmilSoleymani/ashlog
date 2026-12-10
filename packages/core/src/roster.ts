import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db/index.ts";
import { agents, boards, issues, MODEL_TIERS, runs } from "./db/schema.ts";
import { getIssue } from "./issues.ts";
import { RunSchema, toRun } from "./runs.ts";
import { quietState } from "./sweeps.ts";

// The roster (CONTEXT.md: Roster): every agent with its latest run and the
// state that run is in, computed when read so it never waits for a sweep.

export const ROSTER_STATES = ["working", "idle", "stale", "dead"] as const;
export type RosterState = (typeof ROSTER_STATES)[number];

export const RosterIssueSchema = z.object({
  key: z.string(),
  title: z.string(),
  /** The issue's effective model tier, shown beside the model the run reported. */
  modelTier: z.enum(MODEL_TIERS),
  /** When the run claimed it. */
  claimedAt: z.string(),
});
export type RosterIssue = z.infer<typeof RosterIssueSchema>;

export const RosterEntrySchema = z.object({
  agent: z.string(),
  /**
   * Working: a live run holding an issue. Idle: a live run holding nothing.
   * Stale and Dead: quiet past the stale or dead time of the held issue's board
   * (the defaults when it holds none), or ended by the sweep as dead. Null when
   * the agent has no live run: it never started one, or its last run ended itself.
   */
  state: z.enum(ROSTER_STATES).nullable(),
  /** The agent's latest run, live or ended; null when it never started one. */
  run: RunSchema.nullable(),
  /** The issue the run holds, or null. */
  heldIssue: RosterIssueSchema.nullable(),
});
export type RosterEntry = z.infer<typeof RosterEntrySchema>;

export const RosterSchema = z.object({
  /** Every agent, by name. */
  agents: z.array(RosterEntrySchema),
});
export type Roster = z.infer<typeof RosterSchema>;

/** Lists every agent with its latest run, that run's state and the issue it holds. */
export function getRoster(db: Database, now = new Date()): Roster {
  const latest = sql`(select max(r.id) from ${runs} r where r.agent_id = ${agents.id})`;
  const rows = db
    .select({
      agent: agents.name,
      run: runs,
      issueId: issues.id,
      claimedAt: issues.claimedAt,
      staleAfter: boards.staleAfterMinutes,
      deadAfter: boards.deadAfterMinutes,
    })
    .from(agents)
    .leftJoin(runs, eq(runs.id, latest))
    .leftJoin(issues, eq(issues.claimRunId, runs.id))
    .leftJoin(boards, eq(boards.id, issues.boardId))
    .orderBy(agents.name)
    .all();
  return {
    agents: rows.map((row): RosterEntry => {
      const { run } = row;
      if (!run) return { agent: row.agent, state: null, run: null, heldIssue: null };
      let heldIssue: RosterIssue | null = null;
      if (row.issueId !== null) {
        const issue = getIssue(db, row.issueId);
        heldIssue = {
          key: issue.key,
          title: issue.title,
          modelTier: issue.modelTier,
          claimedAt: row.claimedAt ?? run.startedAt,
        };
      }
      return {
        agent: row.agent,
        state: runState(run, row, heldIssue, now),
        run: toRun(run, row.agent),
        heldIssue,
      };
    }),
  };
}

function runState(
  run: typeof runs.$inferSelect,
  board: { staleAfter: number | null; deadAfter: number | null },
  held: RosterIssue | null,
  now: Date,
): RosterState | null {
  if (run.endedAt !== null) return run.endReason === "dead" ? "dead" : null;
  const quiet = quietState(run.lastHeartbeatAt, board.staleAfter, board.deadAfter, now);
  if (quiet === "dead") return "dead";
  if (quiet === "stale" || run.staleAt !== null) return "stale";
  return held ? "working" : "idle";
}
