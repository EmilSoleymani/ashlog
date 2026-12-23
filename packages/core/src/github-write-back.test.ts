import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pullRequestLinks } from "./db/schema.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  AshlogError,
  addGitHubConnection,
  addPullRequestLink,
  checkGitHubAppInstall,
  convertGitHubApp,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  type GitHubConnectionContext,
  getIssue,
  getPullRequest,
  listGitHubConnections,
  replaceGitHubConnectionToken,
  setGitHubWriteBack,
  startGitHubApp,
  WRITE_RETRY_MS,
  watchRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
const PUBLIC = "https://ashlog.example";
const MINUTE = 60_000;

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
});
afterAll(() => github.close());

type Writes = ("comments" | "statuses")[];

let count = 0;
/** Board ASH watching a repo of its own, two issues, and a poller on a clock the test moves. */
function setup() {
  const owner = `owner${++count}`;
  const repo = `${owner}/game`;
  github.addRepo(repo);
  const db = createTestDatabase();
  const ctx: GitHubConnectionContext = { box: ephemeralSecretBox(), apiUrl: github.url };
  // The clock starts now, since App tokens are checked against the real time.
  let now = Date.now();
  const poller = createPullRequestPoller(db, ctx, {
    clock: () => new Date(now),
    sleep: async () => {},
    publicUrl: `${PUBLIC}/`,
  });
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createIssue(db, person, "ASH", { type: "task", title: "One" });
  createIssue(db, person, "ASH", { type: "task", title: "Two" });

  /** Makes the fake know a fine-grained token on the repo with these write permissions. */
  const token = (name: string, writes: Writes) => {
    const value = `github_pat_${owner}_${name}`;
    const expiresAt = new Date(now + 60 * 24 * 60 * MINUTE);
    const permissions = writes.length > 0 ? { push: true } : {};
    github.addToken(value, { login: owner, expiresAt, repos: [repo], permissions, writes });
    return value;
  };
  const watch = () => watchRepo(db, person, "ASH", { repo });
  /** A token connection that reaches the repo, its toggles on. */
  async function withToken(writes: Writes, toggles = { comments: true, statuses: true }) {
    const { id } = await addGitHubConnection(db, ctx, person, { token: token("read", []) });
    await setGitHubWriteBack(db, ctx, person, id, toggles);
    if (writes.length > 0) {
      const input = { token: token("write", writes) };
      await replaceGitHubConnectionToken(db, ctx, person, id, input);
    }
    watch();
    return id;
  }
  /** An installed App connection, read-only as Ashlog makes it. */
  async function withApp() {
    github.login = owner;
    const started = startGitHubApp(db, ctx, person, { origin: "http://127.0.0.1:3000" });
    const body = new URLSearchParams({ manifest: JSON.stringify(started.manifest) });
    const res = await fetch(started.postUrl, { method: "POST", body, redirect: "manual" });
    const code = new URL(res.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const { id, app } = await convertGitHubApp(db, ctx, person, started.state, { code });
    await fetch(app?.installUrl ?? "", { redirect: "manual" });
    await checkGitHubAppInstall(db, ctx, person, id);
    watch();
    return id;
  }
  const pull = (number: number, title: string, sha: string, extra = {}) =>
    github.addPull(repo, { number, title, body: "", head: { ref: "work", sha }, ...extra });
  return {
    db,
    ctx,
    repo,
    token,
    withToken,
    withApp,
    pull,
    connection: (id: number) => {
      const found = listGitHubConnections(db, person).find((c) => c.id === id);
      if (!found) throw new Error(`No connection ${id}`);
      return found;
    },
    /** Polls again once the open list is due, or later. */
    poll: (later = MINUTE) => {
      now += later;
      return poller.poll();
    },
    comments: (number: number) => github.commentsOn(repo, number).map((c) => c.body),
    contexts: (sha: string) => github.statusesOf(repo, sha).map((s) => s.context),
    writes: () =>
      github.requests.filter((r) => r.method !== "GET" && r.path.startsWith(`/repos/${repo}/`))
        .length,
  };
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (err) => (err instanceof AshlogError ? err.code : Promise.reject(err)),
  );

describe("write-back toggles", () => {
  it("are off on a new connection, and nothing is written", async () => {
    const t = setup();
    const id = await t.withToken([], { comments: false, statuses: false });
    t.pull(1, "ASH-1", "a1");
    expect(await t.poll()).toMatchObject({ written: 0, failed: [] });
    expect(getIssue(t.db, "ASH-1").pullRequests).toHaveLength(1);
    expect(t.writes()).toBe(0);
    expect(t.connection(id).writeBack).toEqual({
      comments: { enabled: false, problem: null },
      statuses: { enabled: false, problem: null },
    });
  });

  it("change one at a time, by people only", async () => {
    const t = setup();
    const id = await t.withToken([], { comments: true, statuses: false });
    await setGitHubWriteBack(t.db, t.ctx, person, id, { statuses: true });
    expect(t.connection(id).writeBack).toMatchObject({
      comments: { enabled: true },
      statuses: { enabled: true },
    });
    const set = (actor: Actor, connection: number, input: object) =>
      codeOf(setGitHubWriteBack(t.db, t.ctx, actor, connection, input));
    expect(await set(agent, id, { comments: true })).toBe("person_only");
    expect(await set(person, id, {})).toBe("validation_failed");
    expect(await set(person, 999, { comments: true })).toBe("not_found");
  });

  it("let a fine-grained token that writes replace the read-only one", async () => {
    const t = setup();
    const writing = { token: t.token("write", ["comments"]) };
    const id = await t.withToken([], { comments: false, statuses: false });
    const replace = () => codeOf(replaceGitHubConnectionToken(t.db, t.ctx, person, id, writing));
    expect(await replace()).toBe("github_token_refused");
    await setGitHubWriteBack(t.db, t.ctx, person, id, { comments: true });
    expect(await replace()).toBeUndefined();
  });
});

describe("back-link comments", () => {
  it("are written once per link, on open linked pull requests only", async () => {
    const t = setup();
    await t.withToken(["comments"], { comments: true, statuses: false });
    t.pull(1, "ASH-1 and ASH-2", "a1");
    t.pull(2, "Nothing", "a2");
    t.pull(3, "ASH-1", "a3", { state: "closed" });
    expect(await t.poll()).toMatchObject({ written: 2, failed: [] });
    const both = [
      `Ashlog: [ASH-1](${PUBLIC}/issues/ASH-1)`,
      `Ashlog: [ASH-2](${PUBLIC}/issues/ASH-2)`,
    ];
    expect(t.comments(1)).toEqual(both);
    expect([...t.comments(2), ...t.comments(3)]).toEqual([]);

    // Not again on the next poll, or for a new head.
    t.pull(1, "ASH-1 and ASH-2", "b1");
    expect((await t.poll()).written).toBe(0);
    expect(t.comments(1)).toEqual(both);
    expect(t.contexts("a1")).toEqual([]);

    // A link made later gets its own on the next pass, before the open list is due again.
    addPullRequestLink(t.db, person, "ASH-1", { url: `https://github.com/${t.repo}/pull/2` });
    expect(await t.poll(10_000)).toMatchObject({ polled: [], written: 1 });
    expect(t.comments(2)).toEqual([both[0]]);
  });

  it("are not repeated when GitHub has one Ashlog did not note", async () => {
    const t = setup();
    await t.withToken(["comments"], { comments: true, statuses: false });
    t.pull(1, "ASH-1", "a1");
    await t.poll();
    // As if Ashlog stopped between GitHub's answer and its own note, 100 comments later.
    t.db.update(pullRequestLinks).set({ commentedAt: null }).run();
    github.commentsOn(t.repo, 1).unshift(...Array.from({ length: 100 }, () => ({ body: "Hi" })));
    expect((await t.poll()).written).toBe(0);
    expect(t.comments(1)).toHaveLength(101);
    expect(t.db.select().from(pullRequestLinks).get()?.commentedAt).not.toBeNull();
  });

  it("go on past a locked pull request, which is tried again later", async () => {
    const t = setup();
    const id = await t.withToken(["comments"], { comments: true, statuses: false });
    t.pull(1, "ASH-1", "a1");
    t.pull(2, "ASH-1", "a2");
    github.lock(t.repo, 1);
    const first = await t.poll();
    expect(first.written).toBe(1);
    expect(first.failed.map((f) => f.list)).toEqual([`${t.repo}#1 comments`]);
    // It says nothing about the token's permissions.
    expect(t.connection(id).writeBack.comments.problem).toBeNull();
    expect((await t.poll()).failed).toEqual([]);
    expect((await t.poll(WRITE_RETRY_MS)).failed).toHaveLength(1);
  });
});

describe("commit statuses", () => {
  it("are written once per head, and never count as CI", async () => {
    const t = setup();
    await t.withToken(["statuses"], { comments: false, statuses: true });
    t.pull(1, "ASH-1", "a1");
    expect(await t.poll()).toMatchObject({ written: 1, failed: [] });
    expect(github.statusesOf(t.repo, "a1")).toMatchObject([
      { context: "Ashlog: ASH-1", state: "success", target_url: `${PUBLIC}/issues/ASH-1` },
    ]);
    expect((await t.poll()).written).toBe(0);
    expect(getPullRequest(t.db, t.repo, 1).ci?.state).toBe("none");

    t.pull(1, "ASH-1", "b1");
    expect((await t.poll()).written).toBe(1);
    // Back on the first head, which has its status already.
    t.pull(1, "ASH-1", "a1");
    expect((await t.poll()).written).toBe(0);
    expect(t.contexts("a1")).toEqual(["Ashlog: ASH-1"]);
    expect(t.contexts("b1")).toEqual(["Ashlog: ASH-1"]);
    expect(t.comments(1)).toEqual([]);
  });
});

describe("a missing permission", () => {
  it("shows on a token connection after one refusal, and goes when the token is replaced", async () => {
    const t = setup();
    const id = await t.withToken(["statuses"]);
    t.pull(1, "ASH-1", "a1");
    t.pull(2, "ASH-1", "a2");
    const first = await t.poll();
    // One refusal is enough to stop asking; the other feature goes on.
    expect(first.failed.map((f) => f.list)).toEqual([`${t.repo}#1 comments`]);
    expect(first.written).toBe(2);
    expect(t.connection(id).writeBack.comments.problem).toContain("Pull requests permission");
    expect(t.connection(id).writeBack.statuses.problem).toBeNull();
    expect((await t.poll()).failed).toEqual([]);

    const input = { token: t.token("both", ["comments", "statuses"]) };
    await replaceGitHubConnectionToken(t.db, t.ctx, person, id, input);
    expect(t.connection(id).writeBack.comments.problem).toBeNull();
    expect(await t.poll()).toMatchObject({ written: 2, failed: [] });
  });

  it("shows on an App as soon as the toggle is on, and nothing is tried until it is approved", async () => {
    const t = setup();
    const id = await t.withApp();
    t.pull(1, "ASH-1", "a1");
    const on = await setGitHubWriteBack(t.db, t.ctx, person, id, {
      comments: true,
      statuses: true,
    });
    expect(on.writeBack.comments.problem).toContain("Pull requests permission to Read and write");
    expect(on.writeBack.statuses.problem).toContain("Commit statuses permission");
    expect(on.app?.permissionsUrl).toBe(`${github.url}/settings/apps/${on.app?.slug}/permissions`);
    expect(on.app?.installationUrl).toMatch(/\/settings\/installations\/\d+$/);
    expect(await t.poll()).toMatchObject({ written: 0, failed: [] });
    expect(t.writes()).toBe(0);

    // Approved on GitHub: found by Check install, with a token that has it.
    await fetch(on.app?.permissionsUrl ?? "");
    const checked = await checkGitHubAppInstall(t.db, t.ctx, person, id);
    expect(checked.writeBack.comments).toEqual({ enabled: true, problem: null });
    expect(await t.poll()).toMatchObject({ written: 2, failed: [] });
    expect(t.comments(1)).toHaveLength(1);
    expect(t.contexts("a1")).toEqual(["Ashlog: ASH-1"]);
  });

  it("is noticed approved by the poller too", async () => {
    const t = setup();
    const id = await t.withApp();
    t.pull(1, "ASH-1", "a1");
    const on = await setGitHubWriteBack(t.db, t.ctx, person, id, { comments: true });
    await t.poll();
    await fetch(on.app?.permissionsUrl ?? "");
    expect((await t.poll()).written).toBe(0);
    expect((await t.poll(WRITE_RETRY_MS)).written).toBe(1);
    expect(t.connection(id).writeBack.comments.problem).toBeNull();
  });
});

it("writes through the connection with the toggle on, not the one that syncs", async () => {
  const t = setup();
  // The older connection syncs the repo and may not write.
  await addGitHubConnection(t.db, t.ctx, person, { token: t.token("sync", []) });
  await t.withToken(["comments"], { comments: true, statuses: false });
  t.pull(1, "ASH-1", "a1");
  expect(await t.poll()).toMatchObject({ written: 1, failed: [] });
});
