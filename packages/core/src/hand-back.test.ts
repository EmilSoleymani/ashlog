import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  addComment,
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
  type HandBackInput,
  handBack,
  listColumns,
  listComments,
  listIssueActivity,
  moveIssue,
  startRun,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-10T10:00:00Z");
const t1 = new Date("2026-12-10T11:00:00Z");
const t2 = new Date("2026-12-10T12:00:00Z");
const t3 = new Date("2026-12-10T13:00:00Z");
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };
const PR = "https://github.com/acme/app/pull/12";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

/** A person moves ASH-1 back to the top of Todo. */
function toTodo(db: Database, at: Date) {
  const col = listColumns(db, "ASH").find((c) => c.category === "todo")?.id ?? 0;
  moveIssue(db, DEFAULT_PERSON, "ASH-1", { columnId: col }, at);
}

/** Board ASH with one Ready for agent issue, and a run that has claimed it. */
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
  const claim = (at = t1): Actor => {
    const actor: Actor = {
      kind: "agent",
      id: "night-loop",
      runId: startRun(db, { kind: "agent", id: "night-loop" }, RUN, at).id,
    };
    expect(claimNext(db, actor, { boards: ["ASH"] }, at).code).toBe("claimed");
    return actor;
  };
  const back = (actor: Actor, input: HandBackInput, at = t2) => handBack(db, actor, input, at);
  return { db, claim, back };
}

describe("hand back", () => {
  it("done moves the issue to In review, stores its pull requests and ends the claim", () => {
    const { db, claim, back } = setup();
    const actor = claim();
    const out = back(actor, { outcome: "done", summary: "Built it.", pullRequests: [PR, PR] });
    expect(out.outcome).toBe("done");
    expect(out.issue).toMatchObject({
      statusCategory: "in_review",
      claim: null,
      readiness: "ready_for_agent",
      pullRequests: [PR],
    });
    expect(getIssue(db, "ASH-1").pullRequests).toEqual([PR]);
    const activity = listIssueActivity(db, "ASH-1").activity[0];
    expect(activity).toMatchObject({
      action: "issue.handed_back",
      actor: { kind: "agent", id: "night-loop", runId: actor.runId },
      changes: {
        outcome: { from: null, to: "done" },
        pullRequests: { from: [], to: [PR] },
        claim: { to: null },
      },
    });
  });

  it("posts the summary as the run's comment, for every outcome", () => {
    for (const outcome of ["done", "needs_person", "gave_up"] as const) {
      const { db, claim, back } = setup();
      const actor = claim();
      const pullRequests = outcome === "done" ? [PR] : undefined;
      const out = back(actor, { outcome, summary: `Summary ${outcome}`, pullRequests });
      expect(out.comment).toMatchObject({
        body: `Summary ${outcome}`,
        actor: { kind: "agent", id: "night-loop", runId: actor.runId },
        sessionLink: RUN.sessionLink,
      });
      expect(listComments(db, "ASH-1").comments.map((c) => c.body)).toEqual([`Summary ${outcome}`]);
    }
  });

  it("requires a summary", () => {
    const { claim, back } = setup();
    const actor = claim();
    expect(codeOf(() => back(actor, { outcome: "gave_up", summary: "  " }))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => back(actor, { outcome: "gave_up" } as HandBackInput))).toBe(
      "validation_failed",
    );
  });

  it("done requires at least one well-formed GitHub pull request URL; other outcomes take none", () => {
    const { claim, back } = setup();
    const actor = claim();
    const done = (pullRequests?: string[]) => () =>
      back(actor, { outcome: "done", summary: "x", pullRequests });
    expect(codeOf(done())).toBe("validation_failed");
    expect(codeOf(done([]))).toBe("validation_failed");
    for (const bad of [
      "http://github.com/acme/app/pull/1",
      "https://gitlab.com/acme/app/pull/1",
      "https://github.com/acme/app/issues/1",
      "https://github.com/acme/app/pull/0",
      "https://github.com/acme/pull/1",
    ]) {
      expect(codeOf(done([bad])), bad).toBe("validation_failed");
    }
    expect(
      codeOf(() => back(actor, { outcome: "gave_up", summary: "x", pullRequests: [PR] })),
    ).toBe("validation_failed");
  });

  it("needs a person sets Ready for human, keeps the column and is not a send-back", () => {
    const { db, claim, back } = setup();
    const out = back(claim(), { outcome: "needs_person", summary: "Needs a designer." });
    expect(out.issue).toMatchObject({
      readiness: "ready_for_human",
      statusCategory: "in_progress",
      claim: null,
    });
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      action: "issue.handed_back",
      changes: { outcome: { to: "needs_person" }, readiness: { to: "ready_for_human" } },
    });
  });

  it("gave up is a send-back: to Todo, and two in a row drop readiness to Needs triage", () => {
    const { db, claim, back } = setup();
    const first = back(claim(), { outcome: "gave_up", summary: "Tests fail." });
    expect(first.issue).toMatchObject({
      statusCategory: "todo",
      claim: null,
      readiness: "ready_for_agent",
    });
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      action: "issue.sent_back",
      changes: { outcome: { to: "gave_up" } },
    });
    const second = back(claim(t2), { outcome: "gave_up", summary: "Still failing." }, t3);
    expect(second.issue).toMatchObject({ statusCategory: "todo", readiness: "needs_triage" });
  });

  it("ending a run while holding a claim is a send-back that counts toward the two", () => {
    const { db, claim, back } = setup();
    back(claim(), { outcome: "gave_up", summary: "Tests fail." });
    const actor = claim(t2);
    endRun(db, actor, t3);
    expect(getIssue(db, "ASH-1")).toMatchObject({
      statusCategory: "todo",
      claim: null,
      readiness: "needs_triage",
    });
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      action: "issue.sent_back",
      changes: { outcome: { to: "run_ended" } },
    });
  });

  it("ending a run that holds nothing changes no issue", () => {
    const { db, claim, back } = setup();
    const actor = claim();
    back(actor, { outcome: "done", summary: "Built.", pullRequests: [PR] });
    const before = getIssue(db, "ASH-1");
    endRun(db, actor, t3);
    expect(getIssue(db, "ASH-1")).toEqual(before);
  });

  it("a done hand-back resets the send-back count", () => {
    const { db, claim, back } = setup();
    back(claim(), { outcome: "gave_up", summary: "Tests fail." });
    back(claim(t2), { outcome: "done", summary: "Built.", pullRequests: [PR] }, t2);
    // Back to Todo by hand, then one more send-back: the count started again.
    expect(getIssue(db, "ASH-1").statusCategory).toBe("in_review");
    toTodo(db, t2);
    const out = back(claim(t3), { outcome: "gave_up", summary: "Again." }, t3);
    expect(out.issue.readiness).toBe("ready_for_agent");
  });

  it("records the last done hand-back, so claim next marks only later comments new", () => {
    const { db, claim, back } = setup();
    addComment(db, DEFAULT_PERSON, "ASH-1", { body: "Before" }, t1);
    back(claim(), { outcome: "done", summary: "Built.", pullRequests: [PR] }, t2);
    addComment(db, DEFAULT_PERSON, "ASH-1", { body: "After" }, t3);
    toTodo(db, t3);
    const runId = startRun(db, { kind: "agent", id: "night-loop" }, RUN, t3).id;
    const out = claimNext(db, { kind: "agent", id: "night-loop", runId }, { boards: ["ASH"] }, t3);
    expect(out.comments.map((c) => c.body)).toEqual(["After"]);
  });

  it("refuses a run that holds no claim, a person, and an ended run", () => {
    const { db, claim, back } = setup();
    const actor = claim();
    back(actor, { outcome: "needs_person", summary: "x" });
    expect(codeOf(() => back(actor, { outcome: "needs_person", summary: "x" }))).toBe(
      "issue_not_claimed",
    );
    expect(codeOf(() => back(DEFAULT_PERSON, { outcome: "gave_up", summary: "x" }))).toBe(
      "agent_only",
    );
    endRun(db, actor, t3);
    expect(codeOf(() => back(actor, { outcome: "gave_up", summary: "x" }))).toBe("run_required");
  });
});
