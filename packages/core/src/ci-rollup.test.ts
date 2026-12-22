import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { combineCi } from "./ci-rollup.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  addGitHubConnection,
  checkGitHubAppInstall,
  convertGitHubApp,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  getBoardView,
  getIssue,
  getPullRequest,
  listIssueActivity,
  listIssueRows,
  onLiveEvent,
  removePullRequestLink,
  startGitHubApp,
  watchRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
const T0 = new Date("2027-01-01T00:00:00Z");
const MINUTE = 60_000;

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
});
afterAll(() => github.close());

let nextRepo = 1;

/**
 * Board ASH with one issue, watching a repo of its own through a token
 * connection, classic (reads check runs) unless told otherwise. `pass` polls a
 * minute later each time.
 */
async function setup(token = "ghp_classic") {
  const repo = `octo/ci${nextRepo++}`;
  github.addRepo(repo);
  github.addToken(token, {
    login: "octo",
    expiresAt: new Date(T0.getTime() + 60 * 24 * 60 * MINUTE),
    repos: [repo],
  });
  const db = createTestDatabase();
  /** Commits whose CI GitHub fails to answer for. */
  const broken = new Set<string>();
  const ctx = {
    box: ephemeralSecretBox(),
    apiUrl: github.url,
    fetch: (async (url, init) =>
      [...broken].some((sha) => String(url).includes(`/commits/${sha}/`))
        ? new Response("boom", { status: 500 })
        : fetch(url, init)) as typeof fetch,
  };
  await addGitHubConnection(db, ctx, person, { token }, T0);
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  watchRepo(db, person, "ASH", { repo }, T0);
  createIssue(db, person, "ASH", { type: "task", title: "One" }, T0);
  let now = T0.getTime();
  const poller = createPullRequestPoller(db, ctx, { clock: () => new Date(now) });
  const pull = (number: number, sha: string, fields: Record<string, unknown> = {}) =>
    github.addPull(repo, { number, title: "ASH-1", head: { ref: "x", sha }, ...fields });
  return {
    db,
    repo,
    broken,
    pull,
    pass: async (after = MINUTE) => {
      now += after;
      return poller.poll();
    },
    ci: (number = 1) => getPullRequest(db, repo, number).ci,
    run: (sha: string, name: string, conclusion: string | null) =>
      github.addCheckRun(repo, sha, {
        name,
        status: conclusion ? "completed" : "in_progress",
        conclusion,
      }),
    status: (sha: string, context: string, state: string) =>
      github.addStatus(repo, sha, { context, state }),
    ciRequests: () => github.requests.filter((r) => r.path.startsWith(`/repos/${repo}/commits/`)),
  };
}

describe("combining check runs and statuses", () => {
  const run = (name: string, conclusion: string | null, status = "completed") => ({
    name,
    status,
    conclusion,
  });

  it("is failing over pending over passing, and none without any", () => {
    const ok = run("lint", "success");
    const busy = run("build", null, "in_progress");
    const bad = run("test", "failure");
    expect(combineCi([], [])).toEqual({ state: "none", failing: [] });
    expect(combineCi([ok], [{ context: "ci/x", state: "success" }]).state).toBe("passing");
    expect(combineCi([ok, busy], []).state).toBe("pending");
    expect(combineCi([ok], [{ context: "ci/x", state: "pending" }]).state).toBe("pending");
    expect(combineCi([ok, busy, bad], [])).toEqual({ state: "failing", failing: ["test"] });
  });

  it("names every failing check run and status once, sorted", () => {
    expect(
      combineCi(
        [run("test", "failure"), run("test", "timed_out"), run("e2e", "cancelled")],
        [
          { context: "deploy", state: "error" },
          { context: "a/failed", state: "failure" },
        ],
      ),
    ).toEqual({ state: "failing", failing: ["a/failed", "deploy", "e2e", "test"] });
  });

  it.each([
    ["success", "passing"],
    ["neutral", "passing"],
    ["skipped", "passing"],
    ["failure", "failing"],
    ["timed_out", "failing"],
    ["cancelled", "failing"],
    ["action_required", "failing"],
    ["startup_failure", "failing"],
    ["stale", "pending"],
  ])("counts a check run that ended %s as %s", (conclusion, state) => {
    expect(combineCi([run("x", conclusion)], []).state).toBe(state);
  });
});

describe("the CI rollup of linked pull requests", () => {
  it("combines check runs and statuses, on the issue, its card and row, and the pull request", async () => {
    const { db, pull, pass, ci, run, status } = await setup();
    pull(1, "a1");
    run("a1", "lint", "success");
    run("a1", "unit", "failure");
    status("a1", "ci/deploy", "error");
    const result = await pass();
    expect(result).toMatchObject({ ciChanged: 1, failed: [] });
    const expected = { state: "failing", failing: ["ci/deploy", "unit"], statusesOnly: false };
    expect(ci()).toEqual(expected);
    const linked = [{ number: 1, state: "open", headSha: "a1", ci: expected }];
    expect(getIssue(db, "ASH-1").linkedPullRequests).toMatchObject(linked);
    expect(listIssueRows(db, "ASH").rows[0]?.linkedPullRequests).toMatchObject(linked);
    expect(getBoardView(db, "ASH").rows[0]?.cards[0]?.linkedPullRequests).toMatchObject(linked);
  });

  it("follows the head sha and never shows the old commit's result for the new one", async () => {
    const { pull, pass, ci, run, repo, broken } = await setup();
    pull(1, "b1");
    run("b1", "unit", "failure");
    await pass();
    expect(ci()?.state).toBe("failing");

    // The new head is known, but its CI can't be read yet.
    pull(1, "b2");
    run("b2", "unit", null);
    broken.add("b2");
    const result = await pass();
    expect(result.failed.map((f) => f.list)).toEqual([`${repo}#1 CI`]);
    expect(ci()).toBeNull();

    broken.clear();
    await pass();
    expect(ci()).toEqual({ state: "pending", failing: [], statusesOnly: false });
    run("b2", "e2e", "failure");
    await pass();
    expect(ci()).toMatchObject({ state: "failing", failing: ["e2e"] });
  });

  it("reads statuses only through a fine-grained token, and says so", async () => {
    const { pull, pass, ci, run, status, ciRequests } = await setup("github_pat_11AAci");
    pull(1, "c1");
    run("c1", "unit", "failure");
    status("c1", "ci/deploy", "success");
    await pass();
    expect(ci()).toEqual({ state: "passing", failing: [], statusesOnly: true });
    expect(ciRequests().some((r) => r.path.includes("check-runs"))).toBe(false);
  });

  it("reads check runs through a GitHub App", async () => {
    const db = createTestDatabase();
    const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
    github.addRepo("octo/by-app");
    const started = startGitHubApp(db, ctx, person, { origin: "http://127.0.0.1:3000" });
    const created = await fetch(started.postUrl, {
      method: "POST",
      body: new URLSearchParams({ manifest: JSON.stringify(started.manifest) }),
      redirect: "manual",
    });
    const code = new URL(created.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const { id, app } = await convertGitHubApp(db, ctx, person, started.state, { code });
    await fetch(app?.installUrl ?? "", { redirect: "manual" });
    await checkGitHubAppInstall(db, ctx, person, id);
    createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
    watchRepo(db, person, "ASH", { repo: "octo/by-app" }, T0);
    createIssue(db, person, "ASH", { type: "task", title: "One" }, T0);
    github.addPull("octo/by-app", { number: 1, title: "ASH-1", head: { ref: "x", sha: "p1" } });
    const failed = { name: "unit", status: "completed", conclusion: "failure" };
    github.addCheckRun("octo/by-app", "p1", failed);
    await createPullRequestPoller(db, ctx).poll();
    const expected = { state: "failing", failing: ["unit"], statusesOnly: false };
    expect(getPullRequest(db, "octo/by-app", 1).ci).toEqual(expected);
  });

  it("polls with ETags every minute, even while the pull request list is unchanged", async () => {
    const { pull, pass, ci, run, ciRequests } = await setup();
    pull(1, "d1");
    await pass();
    expect(ci()?.state).toBe("none");
    const first = ciRequests().length;
    expect((await pass(MINUTE / 2)).ciChanged).toBe(0);
    expect(ciRequests()).toHaveLength(first);
    expect((await pass()).ciChanged).toBe(0);
    const again = ciRequests().slice(first);
    expect(again).toHaveLength(2);
    expect(again.every((r) => r.ifNoneMatch)).toBe(true);
    run("d1", "unit", "success");
    expect((await pass()).ciChanged).toBe(1);
    expect(ci()?.state).toBe("passing");
  });

  it("leaves out unlinked and closed pull requests, and keeps a closed one's last rollup", async () => {
    const { pull, pass, ci, run, ciRequests } = await setup();
    pull(1, "e1");
    pull(2, "e2", { title: "No key" });
    run("e1", "unit", "success");
    await pass();
    expect(ci(2)).toBeNull();
    pull(1, "e1", { state: "closed", merged_at: "2027-01-01T00:01:30Z" });
    await pass();
    const seen = ciRequests().length;
    await pass();
    expect(ciRequests()).toHaveLength(seen);
    expect(ciRequests().every((r) => r.path.includes("/commits/e1/"))).toBe(true);
    expect(ci()?.state).toBe("passing");
  });

  it("leaves a removed link out of the issue, the polling and live events", async () => {
    const { db, repo, pull, pass, run, ciRequests } = await setup();
    createIssue(db, person, "ASH", { type: "task", title: "Two" }, T0);
    pull(1, "r1", { title: "ASH-1 and ASH-2" });
    await pass();
    const url = `https://github.com/${repo}/pull/1`;
    removePullRequestLink(db, person, "ASH-1", { url });
    await Promise.resolve();
    expect(getIssue(db, "ASH-1")).toMatchObject({ pullRequests: [], linkedPullRequests: [] });
    const events: unknown[] = [];
    onLiveEvent(db, (event) => events.push(event));
    run("r1", "unit", "success");
    await pass();
    expect(events).toEqual([{ event: "issue.changed", boardKey: "ASH", issueKey: "ASH-2" }]);

    removePullRequestLink(db, person, "ASH-2", { url });
    const seen = ciRequests().length;
    await pass();
    expect(ciRequests()).toHaveLength(seen);
  });

  it("reads a commit two pull requests share once, a draft's too", async () => {
    const { pull, pass, ci, run, ciRequests } = await setup();
    pull(1, "s1");
    pull(2, "s1", { draft: true });
    run("s1", "unit", "success");
    expect((await pass()).ciChanged).toBe(2);
    expect(ciRequests()).toHaveLength(2);
    expect([ci(1)?.state, ci(2)?.state]).toEqual(["passing", "passing"]);
  });

  it("reads every page of check runs", async () => {
    const { pull, pass, ci, run } = await setup();
    pull(1, "f1");
    for (let i = 0; i < 100; i++) run("f1", `job ${i}`, "success");
    run("f1", "last job", "failure");
    await pass();
    expect(ci()).toMatchObject({ state: "failing", failing: ["last job"] });
  });

  it("goes on with the other pull requests when one commit's CI can't be read", async () => {
    const { pull, pass, ci, run, repo, broken } = await setup();
    pull(1, "g1");
    pull(2, "g2");
    run("g2", "unit", "success");
    broken.add("g1");
    const result = await pass();
    expect(result.failed.map((f) => f.list)).toEqual([`${repo}#1 CI`]);
    expect(ci(1)).toBeNull();
    expect(ci(2)?.state).toBe("passing");
  });

  it("stretches the wait when GitHub asks for a longer poll interval", async () => {
    const { pull, pass, ciRequests } = await setup();
    pull(1, "h1");
    github.headers["x-poll-interval"] = "180";
    try {
      await pass();
    } finally {
      delete github.headers["x-poll-interval"];
    }
    const seen = ciRequests().length;
    await pass(2 * MINUTE);
    expect(ciRequests()).toHaveLength(seen);
    await pass();
    expect(ciRequests().length).toBeGreaterThan(seen);
  });

  it("announces the linked issue live when the rollup changes, without activity", async () => {
    const { db, pull, pass, run } = await setup();
    pull(1, "i1");
    await pass();
    const activity = listIssueActivity(db, "ASH-1").activity.length;
    const events: unknown[] = [];
    onLiveEvent(db, (event) => events.push(event));
    await pass();
    expect(events).toEqual([]);
    run("i1", "unit", "failure");
    await pass();
    expect(events).toEqual([{ event: "issue.changed", boardKey: "ASH", issueKey: "ASH-1" }]);
    expect(listIssueActivity(db, "ASH-1").activity).toHaveLength(activity);
  });
});
