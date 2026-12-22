import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  addColumn,
  addGitHubConnection,
  addPullRequestLink,
  claimIssue,
  claimNext,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  firstColumnId,
  getBoard,
  getIssue,
  handBack,
  listIssueActivity,
  moveIssue,
  removePullRequestLink,
  type StatusCategory,
  startRun,
  updateBoard,
  updateIssue,
  watchRepo,
} from "./index.ts";

// Done on merge (ADR 0007), driven through the poller against the fake GitHub.

const person = DEFAULT_PERSON;
const T0 = new Date("2027-01-01T00:00:00Z");
const TOKEN = "github_pat_done_on_merge";
const MERGED = { state: "closed", merged_at: "2027-01-01T00:01:00Z" };
const CLOSED = { state: "closed", merged_at: null };

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
});
afterAll(() => github.close());

let repoCount = 0;

/** Board ASH watching its own fresh repo, with ASH-1 in the given category. */
async function setup(category: StatusCategory = "in_review") {
  const repo = `octo/merge${++repoCount}`;
  github.addRepo(repo);
  github.addToken(TOKEN, {
    login: "octo",
    expiresAt: new Date(T0.getTime() + 60 * 24 * 60 * 60 * 1000),
    repos: [repo],
  });
  const db = createTestDatabase();
  const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
  await addGitHubConnection(db, ctx, person, { token: TOKEN }, T0);
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  watchRepo(db, person, "ASH", { repo }, T0);
  const columnId = (c: StatusCategory) => firstColumnId(db, "ASH", c);
  createIssue(db, person, "ASH", { type: "task", title: "One", columnId: columnId(category) }, T0);
  let now = T0;
  const poller = createPullRequestPoller(db, ctx, { clock: () => now });
  return {
    db,
    columnId,
    /** Adds pull request `number`, or changes its fields; it names ASH-1. */
    pull: (number: number, fields: Record<string, unknown> = {}) => {
      github.addPull(repo, {
        number,
        state: "open",
        title: `ASH-1 part ${number}`,
        head: { ref: `part-${number}`, sha: `sha${number}` },
        ...fields,
      });
      return `https://github.com/${repo}/pull/${number}`;
    },
    /** Polls every list, five minutes after the last time. */
    poll: async () => {
      now = new Date(now.getTime() + 5 * 60_000);
      expect((await poller.poll()).failed).toEqual([]);
      return now;
    },
    move: (to: StatusCategory) => moveIssue(db, person, "ASH-1", { columnId: columnId(to) }, now),
    category: () => getIssue(db, "ASH-1").statusCategory,
  };
}

/** A run of night-loop that has claimed ASH-1. */
function claim(db: Parameters<typeof claimNext>[0]): Actor {
  createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
  updateIssue(db, person, "ASH-1", { readiness: "ready_for_agent" }, T0);
  const agent = { kind: "agent" as const, id: "night-loop" };
  const run = startRun(db, agent, { harness: "h", host: "c", sessionLink: "https://s/1" }, T0);
  const actor = { ...agent, runId: run.id };
  expect(claimNext(db, actor, { boards: ["ASH"] }, T0).code).toBe("claimed");
  return actor;
}

describe("done on merge", () => {
  it("moves an In review issue to the top of the first Done column, as GitHub", async () => {
    const { db, pull, poll, columnId } = await setup();
    addColumn(db, person, "ASH", { name: "Shipped", category: "done" }, T0);
    const done = columnId("done");
    createIssue(db, person, "ASH", { type: "task", title: "Older", columnId: done }, T0);
    pull(1);
    await poll();
    const before = getIssue(db, "ASH-1");
    expect(before.statusCategory).toBe("in_review");
    pull(1, MERGED);
    const at = (await poll()).toISOString();
    const after = getIssue(db, "ASH-1");
    expect(after).toMatchObject({
      columnId: done,
      status: "Done",
      version: before.version + 1,
      updatedAt: at,
    });
    expect(after.rank > getIssue(db, "ASH-2").rank).toBe(true);
    const [moved, merged] = listIssueActivity(db, "ASH-1").activity;
    expect(merged?.action).toBe("pull_request.merged");
    expect(moved).toMatchObject({
      action: "issue.moved",
      actor: { kind: "github", id: "GitHub" },
      pullRequestId: merged?.pullRequestId,
      changes: { status: { from: "In review", to: "Done" } },
    });
  });

  it("waits for every linked pull request, and a closed one counts once another merged", async () => {
    const { pull, poll, category } = await setup();
    pull(1);
    pull(2);
    pull(3, { draft: true });
    await poll();
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("in_review");
    pull(2, CLOSED);
    await poll();
    expect(category()).toBe("in_review");
    pull(3, CLOSED);
    await poll();
    expect(category()).toBe("done");
  });

  it("does not move when every pull request closed without a merge", async () => {
    const { pull, poll, category } = await setup();
    pull(1);
    pull(2);
    await poll();
    pull(1, CLOSED);
    pull(2, CLOSED);
    await poll();
    expect(category()).toBe("in_review");
  });

  it.each(["backlog", "todo", "in_progress", "done", "canceled"] as const)(
    "leaves an issue in %s where it is",
    async (from) => {
      const { db, pull, poll, category } = await setup(from);
      pull(1);
      await poll();
      const { version } = getIssue(db, "ASH-1");
      pull(1, MERGED);
      await poll();
      expect(category()).toBe(from);
      expect(getIssue(db, "ASH-1").version).toBe(version);
    },
  );

  it("does nothing while the board setting is off", async () => {
    const { db, pull, poll, category } = await setup();
    expect(getBoard(db, "ASH").doneOnMerge).toBe(true);
    expect(updateBoard(db, person, "ASH", { doneOnMerge: false }, T0).doneOnMerge).toBe(false);
    pull(1);
    await poll();
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("in_review");
    updateBoard(db, person, "ASH", { doneOnMerge: true }, T0);
    pull(2);
    await poll();
    pull(2, MERGED);
    await poll();
    expect(category()).toBe("done");
  });

  it("never moves an issue back when a pull request reopens", async () => {
    const { pull, poll, category } = await setup();
    pull(1, MERGED);
    pull(2, CLOSED);
    await poll();
    expect(category()).toBe("done");
    pull(2);
    await poll();
    expect(category()).toBe("done");
  });

  it("leaves an issue a person put back into In review until a pull request changes state", async () => {
    const { pull, poll, category, move } = await setup();
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("done");
    move("in_review");
    pull(1, { ...MERGED, title: "ASH-1 renamed" });
    await poll();
    expect(category()).toBe("in_review");
    pull(2);
    await poll();
    pull(2, MERGED);
    await poll();
    expect(category()).toBe("done");
  });

  it("moves an issue a person holds in In review", async () => {
    const { db, pull, poll, category, move } = await setup();
    claimIssue(db, person, "ASH-1", T0);
    move("in_review");
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("done");
  });

  it("moves nothing while a run holds the claim, wherever the issue sits", async () => {
    const { db, pull, poll, category, move } = await setup("todo");
    claim(db);
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("in_progress");
    move("in_review");
    pull(2, MERGED);
    await poll();
    expect(category()).toBe("in_review");
  });

  it("a done hand-back moves on to Done only when its pull requests are already merged", async () => {
    const { db, pull, poll } = await setup("todo");
    const run = claim(db);
    const first = pull(1, MERGED);
    const second = pull(2);
    const at = await poll();
    const out = handBack(
      db,
      run,
      { outcome: "done", summary: "Built it.", pullRequests: [first, second] },
      at,
    );
    expect(out.issue.statusCategory).toBe("in_review");
    pull(2, MERGED);
    await poll();
    expect(getIssue(db, "ASH-1").statusCategory).toBe("done");

    const early = await setup("todo");
    const earlyRun = claim(early.db);
    const only = early.pull(1, MERGED);
    const input = { outcome: "done" as const, summary: "Built it.", pullRequests: [only] };
    const result = handBack(early.db, earlyRun, input, await early.poll());
    expect(result.issue).toMatchObject({ statusCategory: "done", claim: null });
    expect(result.message).toBe("Handed back ASH-1 done: now in Done.");
    const [moved, handedBack] = listIssueActivity(early.db, "ASH-1").activity;
    expect(handedBack).toMatchObject({
      action: "issue.handed_back",
      changes: { status: { from: "In progress", to: "In review" } },
    });
    expect(moved).toMatchObject({ action: "issue.moved", actor: { kind: "github" } });
  });

  it("waits for a handed-back pull request GitHub has not reported yet", async () => {
    const { db, pull, poll } = await setup("todo");
    const run = claim(db);
    const merged = pull(1, MERGED);
    const at = await poll();
    // Names no key, so only the hand-back links it.
    const unseen = pull(2, { title: "Follow-up" });
    const input = { outcome: "done" as const, summary: "Done.", pullRequests: [merged, unseen] };
    expect(handBack(db, run, input, at).issue.statusCategory).toBe("in_review");
    pull(2, { ...MERGED, title: "Follow-up" });
    await poll();
    expect(getIssue(db, "ASH-1").statusCategory).toBe("done");
  });

  it("ignores a removed link, and unlinking the last open pull request moves the issue", async () => {
    const { db, pull, poll, category } = await setup();
    pull(1);
    const second = pull(2);
    await poll();
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("in_review");
    expect(removePullRequestLink(db, person, "ASH-1", { url: second }, T0).statusCategory).toBe(
      "done",
    );
    expect(listIssueActivity(db, "ASH-1").activity.slice(0, 2)).toMatchObject([
      { action: "issue.moved", actor: { kind: "github" } },
      { action: "pull_request.unlinked", actor: { kind: "person" } },
    ]);
  });

  it("does not move when the only merged pull request is unlinked", async () => {
    const { db, pull, poll, category, move } = await setup();
    const first = pull(1, MERGED);
    pull(2, CLOSED);
    await poll();
    move("in_review");
    removePullRequestLink(db, person, "ASH-1", { url: first }, T0);
    expect(category()).toBe("in_review");
  });

  it("moves when a merged pull request is linked back by hand", async () => {
    const { db, pull, poll, category } = await setup();
    const first = pull(1);
    await poll();
    removePullRequestLink(db, person, "ASH-1", { url: first }, T0);
    pull(1, MERGED);
    await poll();
    expect(category()).toBe("in_review");
    expect(addPullRequestLink(db, person, "ASH-1", { url: first }, T0).statusCategory).toBe("done");
  });
});
