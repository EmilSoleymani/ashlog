import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { type Actor, checkActor } from "./actors.ts";
import { sendBack } from "./claims.ts";
import type { Database } from "./db/index.ts";
import { agents, issues, RUN_END_REASONS, runs } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import { getIssue, parse } from "./issues.ts";
import { publishChange, RUN_CHANGED } from "./live.ts";

const HINT =
  "harness 1-100 characters (such as Claude Code), host 1-200, sessionLink 1-2000, " +
  "model optional free text 1-100.";
const START_RUN_HINT =
  "Call start_run (POST /runs) with your harness, host and session link, then send the run id " +
  "it returns with every call: the `Ashlog-Run` header or the `run_id` argument.";

export const RunSchema = z.object({
  /** Made by the server; send it with every call of the run. */
  id: z.number().int(),
  /** The agent the run belongs to. */
  agent: z.string(),
  harness: z.string(),
  host: z.string(),
  sessionLink: z.string(),
  /** The model the run says it uses: free text, only shown. */
  model: z.string().nullable(),
  startedAt: z.string(),
  lastHeartbeatAt: z.string(),
  /** When end_run or the sweep ended it, or null while it is live. */
  endedAt: z.string().nullable(),
  /** When the sweep found it stale; null while it is live and heard from, cleared by any call. */
  staleAt: z.string().nullable(),
  /** end_run, or dead when the sweep ended it; null while it is live. */
  endReason: z.enum(RUN_END_REASONS).nullable(),
});
export type Run = z.infer<typeof RunSchema>;

const text = (max: number) => z.string().trim().min(1).max(max);

export const StartRunSchema = z.strictObject({
  harness: text(100),
  host: text(200),
  sessionLink: text(2000),
  model: text(100).optional(),
});
export type StartRunInput = z.input<typeof StartRunSchema>;

export type RunRow = typeof runs.$inferSelect;

export function toRun(row: RunRow, agent: string): Run {
  return {
    id: row.id,
    agent,
    harness: row.harness,
    host: row.host,
    sessionLink: row.sessionLink,
    model: row.model,
    startedAt: row.startedAt,
    lastHeartbeatAt: row.lastHeartbeatAt,
    endedAt: row.endedAt,
    staleAt: row.staleAt,
    endReason: row.endReason,
  };
}

export function requireAgent(actor: Actor, what: string): Actor {
  if (checkActor(actor).kind !== "agent") {
    throw new AshlogError(
      "agent_only",
      `Only an agent can ${what}.`,
      "Use an agent token. A person token needs no run.",
    );
  }
  return actor;
}

function agentId(db: Database, name: string): number {
  const found = db
    .select({ id: agents.id })
    .from(agents)
    .where(sql`lower(${agents.name}) = lower(${name})`)
    .get();
  if (!found) throw new AshlogError("internal", `No agent ${name}.`, "Check the agent token.");
  return found.id;
}

/** Starts a run of the calling agent. The id is the server's, never the caller's. */
export function startRun(db: Database, actor: Actor, input: StartRunInput, now = new Date()): Run {
  requireAgent(actor, "start a run");
  const parsed = parse(StartRunSchema, input, HINT);
  const at = now.toISOString();
  const row = db
    .insert(runs)
    .values({
      agentId: agentId(db, actor.id),
      harness: parsed.harness,
      host: parsed.host,
      sessionLink: parsed.sessionLink,
      model: parsed.model ?? null,
      startedAt: at,
      lastHeartbeatAt: at,
    })
    .returning()
    .get();
  publishChange(db, RUN_CHANGED);
  return toRun(row, actor.id);
}

/** Reads a run id as sent in a header or argument; anything but a whole number is no run. */
export function parseRunId(value: string | number | undefined | null): number | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : undefined;
  if (value === undefined || value === null || !/^[1-9][0-9]{0,15}$/.test(value.trim())) {
    return undefined;
  }
  return Number(value.trim());
}

/**
 * The check every call makes. A person needs no run and passes as is. An agent
 * must carry a live run of its own; the call is then its heartbeat, and the
 * returned actor carries the run so the change records it, and a stale run is
 * live again.
 */
export function requireRun(
  db: Database,
  actor: Actor,
  runId: string | number | undefined | null,
  now = new Date(),
): Actor {
  checkActor(actor);
  if (actor.kind === "person") return { kind: "person", id: actor.id };
  if (runId === undefined || runId === null || runId === "") {
    throw new AshlogError("run_required", "An agent's call must carry its run.", START_RUN_HINT);
  }
  const id = parseRunId(runId);
  const row =
    id === undefined
      ? undefined
      : db
          .update(runs)
          .set({ lastHeartbeatAt: now.toISOString(), staleAt: null })
          .where(
            and(eq(runs.id, id), eq(runs.agentId, agentId(db, actor.id)), isNull(runs.endedAt)),
          )
          .returning({ id: runs.id })
          .get();
  if (!row) {
    throw new AshlogError(
      "run_required",
      `Run ${String(runId)} is not a live run of agent ${actor.id}.`,
      `It may have ended or belong to another agent. ${START_RUN_HINT}`,
    );
  }
  return { kind: "agent", id: actor.id, runId: row.id };
}

/** The live run the call carries, checked again here so no caller can skip the rule. */
function currentRun(db: Database, actor: Actor, now: Date): RunRow {
  requireAgent(actor, "use a run");
  const { runId } = requireRun(db, actor, actor.runId, now);
  const row =
    runId === undefined ? undefined : db.select().from(runs).where(eq(runs.id, runId)).get();
  if (!row) throw new AshlogError("internal", "The run vanished.", "Try again.");
  return row;
}

/** The explicit heartbeat: moves the run's last heartbeat and returns the run. */
export function heartbeat(db: Database, actor: Actor, now = new Date()): Run {
  return toRun(currentRun(db, actor, now), actor.id);
}

/**
 * Ends the run the call carries. Later calls with it fail. Ending a run that
 * still holds a claim is a send-back (CONTEXT.md: Send-back).
 */
export function endRun(db: Database, actor: Actor, now = new Date()): Run {
  return db.transaction(() => {
    const row = currentRun(db, actor, now);
    const at = now.toISOString();
    const held = db
      .select({ id: issues.id })
      .from(issues)
      .where(eq(issues.claimRunId, row.id))
      .get();
    if (held) {
      sendBack(db, { kind: "agent", id: actor.id, runId: row.id }, getIssue(db, held.id), at, {
        outcome: { from: null, to: "run_ended" },
      });
    }
    const ended = db
      .update(runs)
      .set({ endedAt: at, endReason: "end_run" })
      .where(eq(runs.id, row.id))
      .returning()
      .get();
    publishChange(db, RUN_CHANGED);
    return toRun(ended ?? row, actor.id);
  });
}

/** The session link of each run, for showing on comments. */
export function sessionLinks(db: Database, ids: readonly number[]): Map<number, string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  return new Map(
    db
      .select({ id: runs.id, link: runs.sessionLink })
      .from(runs)
      .where(sql`${runs.id} in ${unique}`)
      .all()
      .map((r) => [r.id, r.link]),
  );
}
