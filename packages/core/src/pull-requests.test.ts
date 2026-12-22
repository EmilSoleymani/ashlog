import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  AshlogError,
  addGitHubConnection,
  addPullRequestLink,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  getIssue,
  issueKeysIn,
  listIssueActivity,
  removePullRequestLink,
  runIdInTrailer,
  startPullRequestPoller,
  startRun,
  watchRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
const T0 = new Date("2027-01-01T00:00:00Z");
const TOKEN = "github_pat_11AApoller";
const at = (ms: number) => new Date(T0.getTime() + ms);

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
  for (const r of ["octo/game", "octo/other"]) github.addRepo(r);
  github.addToken(TOKEN, {
    login: "octo",
    expiresAt: new Date(T0.getTime() + 60 * 24 * 60 * 60 * 1000),
    repos: ["octo/game", "octo/other"],
  });
});
afterAll(() => github.close());

/** A pull request as the fake GitHub's list returns it; every one gets its own number. */
let nextNumber = 1;
function pull(fields: Record<string, unknown> = {}) {
  const number = nextNumber++;
  return {
    number,
    html_url: `https://github.com/octo/game/pull/${number}`,
    title: "Work",
    body: "",
    head: { ref: "feature", sha: "aaa" },
    user: { login: "octo" },
    ...fields,
  };
}

/**
 * Boards ASH (watches octo/game) and GAME (watches octo/other), two ASH issues
 * and one GAME issue; a poller on a clock the test moves. Each setup polls its
 * own repo copy, so tests do not see each other's pull requests.
 */
async function setup() {
  const repo = `octo/game${nextNumber}`;
  github.addRepo(repo);
  github.addToken(TOKEN, {
    login: "octo",
    expiresAt: new Date(T0.getTime() + 60 * 24 * 60 * 60 * 1000),
    repos: [repo, "octo/other"],
  });
  const db = createTestDatabase();
  const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
  await addGitHubConnection(db, ctx, person, { token: TOKEN }, T0);
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  createBoard(db, person, { key: "GAME", name: "Game" }, T0);
  watchRepo(db, person, "ASH", { repo }, T0);
  watchRepo(db, person, "GAME", { repo: "octo/other" }, T0);
  createIssue(db, person, "ASH", { type: "task", title: "One" }, T0);
  createIssue(db, person, "ASH", { type: "task", title: "Two" }, T0);
  createIssue(db, person, "GAME", { type: "task", title: "Game one" }, T0);
  let now = T0;
  const sleeps: number[] = [];
  const poller = createPullRequestPoller(db, ctx, {
    clock: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  const add = (fields: Record<string, unknown> = {}) =>
    github.addPull(repo, pull({ ...fields, html_url: undefined }) as never);
  return {
    db,
    ctx,
    repo,
    poller,
    sleeps,
    add,
    setNow: (ms: number) => {
      now = at(ms);
    },
    requests: () => github.requests.filter((r) => r.path.startsWith(`/repos/${repo}/`)),
  };
}

describe("issue keys in pull request text", () => {
  it("finds uppercase whole-word keys once each, in order", () => {
    expect(
      issueKeysIn("ASH-12-fix-login", "Fix ASH-3 and GAME-7", "See ASH-3. Also (ASH-4)"),
    ).toEqual(["ASH-12", "ASH-3", "GAME-7", "ASH-4"]);
  });

  it("ignores lowercase keys and keys inside longer words", () => {
    expect(issueKeysIn("claude/ash-12-fix", "ASH-1a ASH-2_b ash-3 Ash-4 ASH-05 A-1")).toEqual([]);
    // XASH-1 is board XASH's key, never ASH-1.
    expect(issueKeysIn("XASH-1")).toEqual(["XASH-1"]);
  });
});

describe("the Ashlog-Run trailer", () => {
  it("is read from its own line of the body", () => {
    expect(runIdInTrailer("Fixes it.\n\nAshlog-Run: 42\n")).toBe(42);
    expect(runIdInTrailer("ashlog-run: 7")).toBe(7);
    expect(runIdInTrailer("Mentions Ashlog-Run: 42 in a sentence")).toBeUndefined();
    expect(runIdInTrailer(null)).toBeUndefined();
  });
});

describe("the pull request poller", () => {
  it("links by key only for boards that watch the repo, many-to-many, as GitHub", async () => {
    const { db, poller, add } = await setup();
    add({ title: "ASH-1 and ASH-2", body: "Also GAME-1 and ASH-99", head: { ref: "x", sha: "1" } });
    add({ title: "Second", head: { ref: "ASH-1-more", sha: "2" } });
    add({ title: "Nothing to link", head: { ref: "ash-1", sha: "3" } });
    const result = await poller.poll();
    expect(result.failed).toEqual([]);
    expect(result.synced).toBe(3);
    expect(getIssue(db, "ASH-1").pullRequests).toHaveLength(2);
    expect(getIssue(db, "ASH-2").pullRequests).toHaveLength(1);
    expect(getIssue(db, "GAME-1").pullRequests).toEqual([]);
    const entry = listIssueActivity(db, "ASH-2").activity[0];
    expect(entry).toMatchObject({
      action: "pull_request.linked",
      actor: { kind: "github", id: "GitHub" },
      changes: { state: { from: null, to: "open" } },
    });
    expect(entry?.pullRequestId).toBeTypeOf("number");
  });

  it("polls open lists every 60 seconds and closed ones every 5 minutes, with ETags", async () => {
    const { poller, requests, setNow, add } = await setup();
    add({ title: "ASH-1" });
    expect((await poller.poll()).polled).toHaveLength(4);
    const first = requests().length;
    setNow(30_000);
    expect((await poller.poll()).polled).toEqual([]);
    setNow(60_000);
    const open = await poller.poll();
    expect(open.polled.filter((l) => l.endsWith(" open"))).toHaveLength(2);
    expect(open.polled.filter((l) => l.endsWith(" closed"))).toHaveLength(0);
    expect(open.synced).toBe(0);
    const again = requests()
      .slice(first)
      .filter((r) => r.path.includes("/pulls?"));
    expect(again.every((r) => r.path.includes("state=open") && r.ifNoneMatch)).toBe(true);
    setNow(300_000);
    expect((await poller.poll()).polled).toHaveLength(4);
  });

  it("records changes and merges on linked issues, and nothing when GitHub answers 304", async () => {
    const { db, poller, setNow, add, repo } = await setup();
    const p = add({ title: "ASH-1", draft: true });
    await poller.poll();
    setNow(60_000);
    await poller.poll();
    expect(listIssueActivity(db, "ASH-1").activity).toHaveLength(2);
    github.addPull(repo, { ...p, number: p.number as number, draft: false, title: "ASH-1 ready" });
    setNow(120_000);
    await poller.poll();
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      action: "pull_request.updated",
      changes: {
        state: { from: "draft", to: "open" },
        title: { from: "ASH-1", to: "ASH-1 ready" },
      },
    });
    github.addPull(repo, {
      ...p,
      number: p.number as number,
      state: "closed",
      draft: false,
      title: "ASH-1 ready",
      merged_at: "2027-01-01T00:04:00Z",
      closed_at: "2027-01-01T00:04:00Z",
    });
    setNow(300_000);
    await poller.poll();
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      action: "pull_request.merged",
      actor: { kind: "github" },
      changes: { state: { from: "open", to: "merged" } },
    });
  });

  it("fetches a pull request that left the open list, so a merge shows within a minute", async () => {
    const { db, poller, setNow, add, repo, requests } = await setup();
    const p = add({ title: "ASH-1" });
    add({ title: "Stays open" });
    await poller.poll();
    github.addPull(repo, {
      ...p,
      number: p.number as number,
      state: "closed",
      merged_at: "2027-01-01T00:00:30Z",
      closed_at: "2027-01-01T00:00:30Z",
    });
    setNow(60_000);
    await poller.poll();
    expect(requests().at(-1)?.path).toBe(`/repos/${repo}/pulls/${p.number}`);
    expect(listIssueActivity(db, "ASH-1").activity[0]).toMatchObject({
      action: "pull_request.merged",
    });
  });

  it("ties a pull request to the run its Ashlog-Run trailer names", async () => {
    const { db, poller, add } = await setup();
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    const run = startRun(
      db,
      { kind: "agent", id: "night-loop" },
      { harness: "h", host: "c", sessionLink: "https://s/1" },
      T0,
    );
    add({ title: "ASH-1", body: `Done.\n\nAshlog-Run: ${run.id}` });
    add({ title: "ASH-2", body: "Ashlog-Run: 9999" });
    await poller.poll();
    const rows = db.$client
      .prepare("SELECT title, run_id AS runId FROM pull_requests ORDER BY id")
      .all();
    expect(rows).toEqual([
      { title: "ASH-1", runId: run.id },
      { title: "ASH-2", runId: null },
    ]);
  });

  it("waits out a rate limit, then polls", async () => {
    const { db, poller, sleeps, add } = await setup();
    add({ title: "ASH-1" });
    github.respondOnce({ status: 429, headers: { "retry-after": "30" } });
    const result = await poller.poll();
    expect(sleeps).toContain(30_000);
    expect(result.failed).toEqual([]);
    expect(getIssue(db, "ASH-1").pullRequests).toHaveLength(1);
  });

  it("stretches a list's wait to GitHub's x-poll-interval", async () => {
    const { poller, setNow, add } = await setup();
    add({ title: "ASH-1" });
    github.headers["x-poll-interval"] = "120";
    try {
      await poller.poll();
    } finally {
      delete github.headers["x-poll-interval"];
    }
    setNow(60_000);
    expect((await poller.poll()).polled).toEqual([]);
    setNow(120_000);
    expect((await poller.poll()).polled.length).toBeGreaterThan(0);
  });

  it("reports a failing list and goes on with the others", async () => {
    const { poller } = await setup();
    github.respondOnce({ status: 500, body: { message: "boom" } });
    const result = await poller.poll();
    expect(result.failed).toHaveLength(1);
    expect(result.polled).toHaveLength(4);
  });

  it("runs on a timer and stops cleanly, cancelling a rate-limit wait", async () => {
    const { db, ctx } = await setup();
    github.respondOnce({ status: 429, headers: { "retry-after": "3600" } });
    const errors: unknown[] = [];
    const stop = startPullRequestPoller(db, ctx, { onError: (e) => errors.push(e) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await stop();
    expect(errors).toEqual([]);
  });
});

describe("linking pull requests by hand", () => {
  const codeOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      if (err instanceof AshlogError) return err.code;
      throw err;
    }
    return undefined;
  };

  it("links and unlinks, recording each in activity as the actor", async () => {
    const { db, repo } = await setup();
    const url = `https://github.com/${repo}/pull/900`;
    expect(addPullRequestLink(db, person, "ASH-1", { url }).pullRequests).toEqual([url]);
    addPullRequestLink(db, person, "ASH-1", { url });
    expect(removePullRequestLink(db, person, "ASH-1", { url }).pullRequests).toEqual([]);
    expect(codeOf(() => removePullRequestLink(db, person, "ASH-1", { url }))).toBe("not_found");
    expect(listIssueActivity(db, "ASH-1").activity.slice(0, 3)).toMatchObject([
      {
        action: "pull_request.unlinked",
        actor: { kind: "person" },
        changes: { pullRequest: { from: url, to: null } },
      },
      { action: "pull_request.linked", changes: { pullRequest: { from: null, to: url } } },
      { action: "issue.created" },
    ]);
  });

  it("refuses a URL that is no pull request and a repo the board does not watch", async () => {
    const { db } = await setup();
    const link = (url: string) => codeOf(() => addPullRequestLink(db, person, "ASH-1", { url }));
    expect(link("https://github.com/octo/other/issues/1")).toBe("validation_failed");
    expect(link("https://github.com/octo/other/pull/1")).toBe("repo_not_watched");
  });

  it("a removed automatic link is not re-added by the poller, but by hand it is", async () => {
    const { db, repo, poller, add, setNow } = await setup();
    const p = add({ title: "ASH-1 and ASH-2" });
    await poller.poll();
    const url = getIssue(db, "ASH-1").pullRequests[0] as string;
    removePullRequestLink(db, person, "ASH-1", { url });
    const entries = listIssueActivity(db, "ASH-1").activity.length;
    // It changes on GitHub, still naming the key, so the poller syncs it again.
    github.addPull(repo, { ...p, number: p.number as number, title: "ASH-1 and ASH-2, more" });
    setNow(60_000);
    expect((await poller.poll()).synced).toBe(1);
    expect(getIssue(db, "ASH-1").pullRequests).toEqual([]);
    expect(listIssueActivity(db, "ASH-1").activity).toHaveLength(entries);
    expect(getIssue(db, "ASH-2").pullRequests).toEqual([url]);
    expect(addPullRequestLink(db, person, "ASH-1", { url }).pullRequests).toEqual([url]);
  });
});
