import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issues } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  claimIssue,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  getIssue,
  listColumns,
  listIssueActivity,
  moveIssue,
  releaseIssue,
  removeColumn,
  startRun,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-09T10:00:00Z");
const t1 = new Date("2026-12-09T11:00:00Z");
const loop: Actor = { kind: "agent", id: "night-loop" };
const someoneElse: Actor = { kind: "person", id: "sam" };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

function setup() {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "One" }, t0);
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Two" }, t0);
  updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" }, t0);
  const column = (category: string) => {
    const found = listColumns(db, "ASH").find((c) => c.category === category);
    if (!found) throw new Error(`no ${category} column`);
    return found;
  };
  return { db, column };
}

/** Stands in for claim next (a later ticket): gives a run of the agent the issue, in progress. */
function agentClaims(db: ReturnType<typeof createTestDatabase>, key: string, inProgress: number) {
  const run = startRun(
    db,
    loop,
    { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" },
    t0,
  );
  const issue = getIssue(db, key);
  db.update(issues)
    .set({
      columnId: inProgress,
      claimActorKind: "agent",
      claimActorId: loop.id,
      claimRunId: run.id,
      claimedAt: t0.toISOString(),
    })
    .where(eq(issues.id, issue.id))
    .run();
  return run;
}

describe("claim issue", () => {
  it("a person claims an open issue: it moves to the first In progress column and shows the claim", () => {
    const { db, column } = setup();
    const before = getIssue(db, "ASH-1");
    const claimed = claimIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(claimed.columnId).toBe(column("in_progress").id);
    expect(claimed.statusCategory).toBe("in_progress");
    expect(claimed.version).toBe(before.version + 1);
    expect(claimed.claim).toEqual({
      kind: "person",
      id: "default",
      runId: null,
      sessionLink: null,
      since: t1.toISOString(),
    });
    expect(getIssue(db, "ASH-1").claim).toEqual(claimed.claim);
    expect(getIssue(db, "ASH-2").claim).toBeNull();
  });

  it("a person may hold many claims; claiming one they hold changes nothing", () => {
    const { db } = setup();
    claimIssue(db, DEFAULT_PERSON, "ASH-1", t0);
    const again = claimIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(again.claim?.since).toBe(t0.toISOString());
    expect(claimIssue(db, DEFAULT_PERSON, "ASH-2", t1).claim?.id).toBe("default");
    expect(getIssue(db, "ASH-1").claim?.id).toBe("default");
  });

  it("keeps an issue in its In progress column when it already sits in one", () => {
    const { db, column } = setup();
    moveIssue(db, DEFAULT_PERSON, "ASH-1", { columnId: column("in_progress").id }, t0);
    const rank = getIssue(db, "ASH-1").rank;
    const claimed = claimIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(claimed.rank).toBe(rank);
  });

  it("refuses agents, closed issues and another person's claim", () => {
    const { db, column } = setup();
    expect(codeOf(() => claimIssue(db, loop, "ASH-1", t1))).toBe("person_only");
    moveIssue(db, DEFAULT_PERSON, "ASH-2", { columnId: column("done").id }, t0);
    expect(codeOf(() => claimIssue(db, DEFAULT_PERSON, "ASH-2", t1))).toBe("issue_closed");
    claimIssue(db, someoneElse, "ASH-1", t0);
    expect(codeOf(() => claimIssue(db, DEFAULT_PERSON, "ASH-1", t1))).toBe("issue_claimed");
    expect(codeOf(() => claimIssue(db, DEFAULT_PERSON, "ASH-99", t1))).toBe("not_found");
  });

  it("refuses when the board has no In progress column", () => {
    const { db, column } = setup();
    removeColumn(db, DEFAULT_PERSON, "ASH", column("in_progress").id, t0);
    expect(codeOf(() => claimIssue(db, DEFAULT_PERSON, "ASH-1", t1))).toBe(
      "column_category_required",
    );
    expect(getIssue(db, "ASH-1").claim).toBeNull();
  });

  it("a person takes over an agent's claim, which is not a send-back", () => {
    const { db, column } = setup();
    agentClaims(db, "ASH-1", column("in_progress").id);
    const taken = claimIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(taken.claim).toMatchObject({ kind: "person", id: "default", runId: null });
    expect(taken.statusCategory).toBe("in_progress");
    expect(taken.readiness).toBe("ready_for_agent");
    const [entry] = listIssueActivity(db, "ASH-1").activity;
    expect(entry?.action).toBe("issue.claimed");
    expect(entry?.changes.claim).toEqual({
      from: { kind: "agent", id: "night-loop", runId: 1 },
      to: { kind: "person", id: "default", runId: null },
    });
  });

  it("shows an agent's claim with its run and session link", () => {
    const { db, column } = setup();
    const run = agentClaims(db, "ASH-1", column("in_progress").id);
    expect(getIssue(db, "ASH-1").claim).toEqual({
      kind: "agent",
      id: "night-loop",
      runId: run.id,
      sessionLink: "https://s/1",
      since: t0.toISOString(),
    });
  });
});

describe("release", () => {
  it("a person releases their own claim: the issue stays where it is", () => {
    const { db, column } = setup();
    claimIssue(db, DEFAULT_PERSON, "ASH-1", t0);
    const released = releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(released.claim).toBeNull();
    expect(released.columnId).toBe(column("in_progress").id);
    expect(released.readiness).toBe("ready_for_agent");
    const [entry] = listIssueActivity(db, "ASH-1").activity;
    expect(entry?.action).toBe("issue.released");
    expect(entry?.changes).toEqual({
      claim: { from: { kind: "person", id: "default", runId: null }, to: null },
    });
  });

  it("releasing an agent's claim is a send-back to the top of Todo", () => {
    const { db, column } = setup();
    agentClaims(db, "ASH-1", column("in_progress").id);
    const sent = releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(sent.claim).toBeNull();
    expect(sent.columnId).toBe(column("todo").id);
    expect(sent.rank > getIssue(db, "ASH-2").rank).toBe(true);
    expect(sent.readiness).toBe("ready_for_agent");
    const [entry] = listIssueActivity(db, "ASH-1").activity;
    expect(entry?.action).toBe("issue.sent_back");
    expect(entry?.actor).toEqual({ kind: "person", id: "default" });
    expect(entry?.changes.claim?.from).toEqual({ kind: "agent", id: "night-loop", runId: 1 });
    expect(entry?.changes.status).toEqual({ from: "In progress", to: "Todo" });
  });

  it("the second send-back in a row drops readiness to Needs triage and starts the count again", () => {
    const { db, column } = setup();
    agentClaims(db, "ASH-1", column("in_progress").id);
    releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    agentClaims(db, "ASH-1", column("in_progress").id);
    const second = releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1);
    expect(second.readiness).toBe("needs_triage");
    const [entry] = listIssueActivity(db, "ASH-1").activity;
    expect(entry?.changes.readiness).toEqual({ from: "ready_for_agent", to: "needs_triage" });
    updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" }, t1);
    agentClaims(db, "ASH-1", column("in_progress").id);
    expect(releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1).readiness).toBe("ready_for_agent");
  });

  it("refuses agents, unclaimed issues and another person's claim", () => {
    const { db } = setup();
    expect(codeOf(() => releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1))).toBe("issue_not_claimed");
    claimIssue(db, someoneElse, "ASH-1", t0);
    expect(codeOf(() => releaseIssue(db, DEFAULT_PERSON, "ASH-1", t1))).toBe("issue_claimed");
    expect(codeOf(() => releaseIssue(db, loop, "ASH-1", t1))).toBe("person_only");
    expect(getIssue(db, "ASH-1").claim?.id).toBe("sam");
  });
});
