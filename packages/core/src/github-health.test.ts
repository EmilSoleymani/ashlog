import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { githubConnections } from "./db/schema.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  addChannel,
  addGitHubConnection,
  archiveBoard,
  checkGitHubAppInstall,
  convertGitHubApp,
  createBoard,
  createIssue,
  createNotifier,
  createPullRequestPoller,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  getIssue,
  getPullRequest,
  type LiveEvent,
  listGitHubConnections,
  listNotificationAttempts,
  type NotificationPayload,
  onLiveEvent,
  removeGitHubConnection,
  replaceGitHubConnectionToken,
  startGitHubApp,
  unwatchRepo,
  watchRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
// Now, because the fake GitHub hands out installation tokens by the real clock.
const T0 = new Date();
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = "github_pat_11AAhealth";
const iso = (minutes: number) => new Date(T0.getTime() + minutes * 60_000).toISOString();

let github: FakeGitHub;
beforeEach(async () => {
  github = await startFakeGitHub();
  for (const repo of ["octo/game", "octo/tools"]) github.addRepo(repo);
  github.addPull("octo/game", { number: 1, title: "ASH-1", head: { ref: "x", sha: "s1" } });
  allow(TOKEN);
});
afterEach(() => github.close());

function allow(token: string, repos = ["octo/game", "octo/tools"], expiresIn = 60 * DAY) {
  github.addToken(token, { login: "octo", expiresAt: new Date(Date.now() + expiresIn), repos });
}

/** Board ASH with one issue, a poller on a clock in minutes, and channels that record. */
function setup(env: Record<string, string> = {}) {
  const db = createTestDatabase();
  const ctx = { box: ephemeralSecretBox(), apiUrl: github.url, env };
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  createIssue(db, person, "ASH", { type: "task", title: "One" }, T0);
  let now = T0;
  const sent: { url: string; body: string }[] = [];
  const notifier = createNotifier(
    db,
    { ...ctx, resolve: async () => ["93.184.215.14"] },
    {
      publicUrl: "https://ashlog.example",
      clock: () => now,
      fetch: (async (url: string, init: RequestInit) => {
        sent.push({ url, body: init.body as string });
        return new Response("ok");
      }) as unknown as typeof fetch,
    },
  );
  const poller = createPullRequestPoller(db, ctx, {
    clock: () => now,
    sleep: async () => {},
    notifier,
  });
  const pollAt = async (minutes: number) => {
    now = new Date(iso(minutes));
    const result = await poller.poll();
    await notifier.settled();
    return result;
  };
  const connection = () => listGitHubConnections(db, person, now)[0];
  const pull = () => getIssue(db, "ASH-1").linkedPullRequests[0];
  const channel = (board = "ASH") =>
    addChannel(
      db,
      { ...ctx, resolve: async () => ["93.184.215.14"] },
      person,
      board,
      {
        kind: "discord",
        name: "GitHub",
        events: ["github_connection_failing"],
        secret: "https://discord.com/api/webhooks/1/abc",
      },
      T0,
    );
  return { db, ctx, pollAt, connection, pull, channel, sent };
}

async function withToken(token = TOKEN, env: Record<string, string> = {}) {
  const s = setup(env);
  const { id } = await addGitHubConnection(s.db, s.ctx, person, { token }, T0);
  watchRepo(s.db, person, "ASH", { repo: "octo/game" }, T0);
  return { ...s, id };
}

async function withApp() {
  const s = setup();
  const started = startGitHubApp(s.db, s.ctx, person, { origin: "http://127.0.0.1:3000" });
  const created = await fetch(started.postUrl, {
    method: "POST",
    body: new URLSearchParams({ manifest: JSON.stringify(started.manifest) }),
    redirect: "manual",
  });
  const code = new URL(created.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const { id, app } = await convertGitHubApp(s.db, s.ctx, person, started.state, { code });
  const install = async (at?: Date) => {
    await fetch(app?.installUrl ?? "", { redirect: "manual" });
    await checkGitHubAppInstall(s.db, s.ctx, person, id, at);
  };
  await install();
  watchRepo(s.db, person, "ASH", { repo: "octo/game" }, T0);
  const fakeApp = [...github.apps.values()][0] as NonNullable<ReturnType<typeof github.apps.get>>;
  return { ...s, id, install, fakeApp };
}

describe("GitHub connection health", () => {
  it("shows the last successful sync and no failure while it works", async () => {
    const { pollAt, connection, pull } = await withToken();
    expect(connection()).toMatchObject({ lastSyncedAt: null, failure: null });
    await pollAt(0);
    await pollAt(1);
    expect(connection()).toMatchObject({ lastSyncedAt: iso(1), failure: null });
    expect(pull()).toMatchObject({ state: "open", notSyncedSince: null });
  });

  it("detects a revoked token, keeps the link and state, and recovers with a new token", async () => {
    const { db, ctx, id, pollAt, connection, pull } = await withToken();
    await pollAt(0);
    github.revokeToken(TOKEN);
    await pollAt(1);
    expect(connection()).toMatchObject({
      lastSyncedAt: iso(0),
      failure: { code: "token_refused", since: iso(1), message: expect.stringMatching(/revoked/) },
    });
    const kept = { state: "open", title: "ASH-1", headSha: "s1", notSyncedSince: iso(0) };
    expect(pull()).toMatchObject(kept);
    expect(getPullRequest(db, "octo/game", 1)).toMatchObject(kept);
    await pollAt(2);
    expect(connection()?.failure?.since).toBe(iso(1));

    allow("github_pat_11AAnew");
    await replaceGitHubConnectionToken(db, ctx, person, id, { token: "github_pat_11AAnew" });
    // Still failing until something is read; the new token is tried at once, not in a minute.
    expect(connection()?.failure).not.toBeNull();
    await pollAt(2.1);
    expect(connection()).toMatchObject({ lastSyncedAt: iso(2.1), failure: null });
    expect(pull()?.notSyncedSince).toBeNull();
  });

  it("tells an expired token from a revoked one", async () => {
    const { pollAt, connection } = await withToken();
    await pollAt(0);
    allow(TOKEN, ["octo/game"], -1000);
    // The connection knows the expiry GitHub gave when it was saved, 60 days on.
    await pollAt(400 * 24 * 60);
    expect(connection()?.failure?.code).toBe("token_expired");
  });

  it("detects a repo it lost, names it, and keeps syncing the others", async () => {
    const { db, pollAt, connection, pull } = await withToken();
    watchRepo(db, person, "ASH", { repo: "octo/tools" }, T0);
    github.addPull("octo/tools", { number: 7, title: "ASH-1", head: { ref: "y", sha: "s7" } });
    await pollAt(0);
    allow(TOKEN, ["octo/tools"]);
    await pollAt(1);
    expect(connection()).toMatchObject({ lastSyncedAt: iso(1) });
    expect(connection()?.failure?.code).toBe("repo_unreachable");
    expect(connection()?.failure?.message).toContain("read octo/game.");
    expect(pull()?.notSyncedSince).toBe(iso(0));
    expect(getPullRequest(db, "octo/tools", 7).notSyncedSince).toBeNull();
  });

  it("detects a repo removed from an App's install; checking the install settles it", async () => {
    const { db, ctx, id, pollAt, connection, pull, fakeApp } = await withApp();
    await pollAt(0);
    expect(connection()?.failure).toBeNull();
    for (const i of fakeApp.installations) i.repos = ["octo/tools"];
    await pollAt(1);
    expect(connection()?.failure?.code).toBe("repo_unreachable");
    await checkGitHubAppInstall(db, ctx, person, id);
    await pollAt(2);
    // Nothing it still serves is broken, but the pull request stays marked.
    expect(connection()?.failure).toBeNull();
    expect(pull()).toMatchObject({ state: "open", notSyncedSince: iso(0) });
  });

  it("detects an uninstalled App though its token is still held, until it is installed again", async () => {
    const { db, ctx, id, pollAt, connection, pull, fakeApp, install } = await withApp();
    await pollAt(0);
    fakeApp.installations = [];
    await pollAt(1);
    expect(connection()?.failure?.code).toBe("app_uninstalled");
    expect(pull()?.notSyncedSince).toBe(iso(0));
    await checkGitHubAppInstall(db, ctx, person, id);
    await pollAt(2);
    expect(connection()?.failure).toMatchObject({ code: "app_uninstalled", since: iso(1) });
    await install();
    await pollAt(3);
    expect(connection()?.failure).toBeNull();
    expect(pull()?.notSyncedSince).toBeNull();
  });

  it("tries a fresh installation token before calling an App broken", async () => {
    const { pollAt, connection } = await withApp();
    await pollAt(0);
    github.respondOnce({ status: 401, body: { message: "Bad credentials" } });
    expect((await pollAt(1)).failed).toEqual([]);
    expect(connection()).toMatchObject({ lastSyncedAt: iso(1), failure: null });
  });

  it("says when the server variable of a token is gone", async () => {
    const env: Record<string, string> = { ASHLOG_SECRET_GH: TOKEN };
    const { pollAt, connection } = await withToken("env:ASHLOG_SECRET_GH", env);
    await pollAt(0);
    delete env.ASHLOG_SECRET_GH;
    await pollAt(1);
    expect(connection()?.failure?.code).toBe("credential_unavailable");
    expect(connection()?.failure?.message).toContain("ASHLOG_SECRET_GH");
  });

  it("does not count outages and rate limits as failing, nor as a sync", async () => {
    const { pollAt, connection, pull } = await withToken();
    await pollAt(0);
    github.respondOnce({ status: 502, body: {} });
    expect((await pollAt(1)).failed).toHaveLength(1);
    const limited = { status: 403, body: { message: "You have exceeded a secondary rate limit" } };
    github.respondOnce(limited);
    expect((await pollAt(2)).failed).toHaveLength(1);
    expect(connection()).toMatchObject({ lastSyncedAt: iso(0), failure: null });
    expect(pull()?.notSyncedSince).toBeNull();
  });

  it("keeps a pull request and marks it when its repo is unwatched or its connection removed", async () => {
    const unwatched = await withToken();
    await unwatched.pollAt(0);
    unwatchRepo(unwatched.db, person, "ASH", "octo/game");
    expect(unwatched.pull()).toMatchObject({ state: "open", notSyncedSince: iso(0) });

    const removed = await withToken();
    await removed.pollAt(0);
    removeGitHubConnection(removed.db, person, removed.id);
    expect(removed.pull()).toMatchObject({ state: "open", notSyncedSince: iso(0) });
  });

  it("announces it to every board when a repo is unwatched or watched, or a connection removed", async () => {
    const { db, id } = await withToken();
    await Promise.resolve();
    const events: LiveEvent[] = [];
    onLiveEvent(db, (e) => events.push(e));
    const change = { event: "board.changed", boardKey: null, issueKey: null };
    const steps = [
      () => unwatchRepo(db, person, "ASH", "octo/game"),
      () => watchRepo(db, person, "ASH", { repo: "octo/game" }),
      () => removeGitHubConnection(db, person, id),
    ];
    for (const step of steps) {
      events.length = 0;
      step();
      await Promise.resolve();
      expect(events).toEqual([change]);
    }
  });

  it("announces a break and a recovery to every board, once each, and never bumps updatedAt", async () => {
    const { db, pollAt } = await withToken();
    await pollAt(0);
    const before = db.select().from(githubConnections).get()?.updatedAt;
    const events: LiveEvent[] = [];
    onLiveEvent(db, (e) => events.push(e));
    github.revokeToken(TOKEN);
    await pollAt(1);
    await pollAt(2);
    const all = { event: "board.changed", boardKey: null, issueKey: null };
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event).toEqual(all);
    const broke = events.length;
    await pollAt(3);
    expect(events).toHaveLength(broke);
    allow(TOKEN);
    await pollAt(4);
    expect(events.length).toBeGreaterThan(broke);
    expect(db.select().from(githubConnections).get()?.updatedAt).toBe(before);
  });
});

describe("the GitHub connection failing event", () => {
  it("fires once per failure episode, and again only after a recovery", async () => {
    const { db, pollAt, channel, sent } = await withToken();
    watchRepo(db, person, "ASH", { repo: "octo/tools" }, T0);
    await channel();
    await pollAt(0);
    expect(sent).toHaveLength(0);
    // One repo lost, then the whole token: still the same episode.
    allow(TOKEN, ["octo/tools"]);
    await pollAt(1);
    expect(sent).toHaveLength(1);
    github.revokeToken(TOKEN);
    for (const minute of [2, 3, 4]) await pollAt(minute);
    expect(sent).toHaveLength(1);
    // An outage in between is no recovery.
    github.respondOnce({ status: 500, body: {} });
    await pollAt(5);
    expect(sent).toHaveLength(1);
    allow(TOKEN);
    await pollAt(6);
    expect(sent).toHaveLength(1);
    github.revokeToken(TOKEN);
    await pollAt(7);
    await pollAt(8);
    expect(sent).toHaveLength(2);
  });

  it("does not fire again when the server restarts mid-episode", async () => {
    const { db, ctx, pollAt, channel, sent } = await withToken();
    await channel();
    github.revokeToken(TOKEN);
    await pollAt(0);
    expect(sent).toHaveLength(1);
    const noted: unknown[] = [];
    const restarted = createPullRequestPoller(db, ctx, {
      clock: () => new Date(iso(1)),
      notifier: {
        notify: (n) => noted.push(n),
        test: async () => ({ ok: true, status: 200, error: null }),
        settled: async () => {},
      },
    });
    await restarted.poll();
    expect(noted).toEqual([]);
  });

  it("goes to every kind of channel that takes it, on any board but an archived one", async () => {
    const { db, ctx, pollAt, channel, sent, id } = await withToken();
    createBoard(db, person, { key: "GAME", name: "Game" }, T0);
    createBoard(db, person, { key: "OLD", name: "Old" }, T0);
    const channels = { ...ctx, resolve: async () => ["93.184.215.14"] };
    const events = ["github_connection_failing" as const];
    const hook = await addChannel(db, channels, person, "ASH", {
      kind: "webhook",
      name: "hook",
      events,
      secret: "https://hooks.example.com/ashlog",
    });
    await addChannel(db, channels, person, "ASH", {
      kind: "telegram",
      name: "phone",
      events,
      secret: "123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw",
      chatId: "42",
    });
    await addChannel(db, channels, person, "ASH", {
      kind: "webhook",
      name: "other events",
      events: ["question_asked", "run_stale", "run_dead"],
      secret: "https://other.example.com/",
    });
    await channel("GAME");
    await channel("OLD");
    archiveBoard(db, person, "OLD");
    github.revokeToken(TOKEN);
    await pollAt(0);

    const hosts = sent.map((s) => new URL(s.url).host).sort();
    expect(hosts).toEqual(["api.telegram.org", "discord.com", "hooks.example.com"]);
    const body = sent.find((s) => s.url.includes("hooks.example.com"))?.body ?? "{}";
    const payload = JSON.parse(body) as NotificationPayload;
    expect(payload).toMatchObject({
      event: "github_connection_failing",
      board: { key: "ASH" },
      issue: null,
      run: null,
      githubConnection: {
        id,
        account: "octo",
        failure: { code: "token_refused", since: iso(0) },
        url: "https://ashlog.example/settings",
      },
    });
    expect(payload.text).toContain("The GitHub connection for octo is failing.");
    expect(body).not.toContain(TOKEN);
    expect(listNotificationAttempts(db, person, "ASH", hook.id)).toMatchObject([
      { purpose: "github_connection_failing", issueKey: null, ok: true },
    ]);
  });
});
