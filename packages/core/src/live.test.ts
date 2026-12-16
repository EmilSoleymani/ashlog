import { describe, expect, it } from "vitest";
import {
  ACTIVITY_ACTIONS,
  type Actor,
  addComment,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  editIssue,
  endRun,
  LIVE_EVENTS,
  type LiveEvent,
  liveEventFor,
  onLiveEvent,
  startRun,
  sweepRuns,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-16T10:00:00Z");
const person = DEFAULT_PERSON;
const NIGHT: Actor = { kind: "agent", id: "night-loop" };
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };
/** Delivery waits for the write to finish: one microtask. */
const settled = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  createIssue(db, person, "ASH", { type: "task", title: "Build it" }, t0);
  const events: LiveEvent[] = [];
  const stop = onLiveEvent(db, (e) => events.push(e));
  return { db, events, stop };
}

describe("live events", () => {
  it("maps every activity action to a stream event", () => {
    for (const action of ACTIVITY_ACTIONS) {
      expect(LIVE_EVENTS).toContain(liveEventFor(action));
    }
    expect(liveEventFor("issue.moved_in")).toBe("issue.changed");
    expect(liveEventFor("comment.added")).toBe("comment.added");
    expect(liveEventFor("comment.edited")).toBe("comment.changed");
    expect(liveEventFor("question.answered")).toBe("question.changed");
  });

  it("announces a recorded change once its write is done, with the board and issue", async () => {
    const { db, events } = setup();
    updateIssue(db, person, "ASH-1", { title: "Build it well" }, t0);
    expect(events).toEqual([]);
    await settled();
    expect(events).toEqual([{ event: "issue.changed", boardKey: "ASH", issueKey: "ASH-1" }]);
  });

  it("sends the same change in one write once", async () => {
    const { db, events } = setup();
    createIssue(db, person, "ASH", { type: "epic", title: "Epic" }, t0);
    await settled();
    events.length = 0;
    // A rename and a new parent record three entries on two issues: one event per issue.
    editIssue(db, person, "ASH-1", { parent: "ASH-2", title: "Renamed" }, t0);
    await settled();
    expect(events.map((e) => e.issueKey).sort()).toEqual(["ASH-1", "ASH-2"]);
  });

  it("names comments apart from other issue changes", async () => {
    const { db, events } = setup();
    addComment(db, person, "ASH-1", { body: "Looks good" }, t0);
    await settled();
    expect(events).toEqual([{ event: "comment.added", boardKey: "ASH", issueKey: "ASH-1" }]);
  });

  it("announces runs that start, end and die to every board", async () => {
    const { db, events } = setup();
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    const run = { ...NIGHT, runId: startRun(db, NIGHT, RUN, t0).id };
    await settled();
    expect(events).toEqual([{ event: "run.changed", boardKey: null, issueKey: null }]);
    endRun(db, run, t0);
    startRun(db, NIGHT, RUN, t0);
    await settled();
    expect(events).toHaveLength(2);
    sweepRuns(db, new Date(t0.getTime() + 24 * 3_600_000));
    await settled();
    expect(events).toHaveLength(3);
    sweepRuns(db, new Date(t0.getTime() + 48 * 3_600_000));
    await settled();
    expect(events).toHaveLength(3);
  });

  it("stops calling a listener once it unsubscribes, and survives a broken one", async () => {
    const { db, events, stop } = setup();
    onLiveEvent(db, () => {
      throw new Error("broken stream");
    });
    stop();
    const later: LiveEvent[] = [];
    onLiveEvent(db, (e) => later.push(e));
    updateIssue(db, person, "ASH-1", { title: "Again" }, t0);
    await settled();
    expect(events).toEqual([]);
    expect(later).toHaveLength(1);
  });
});
