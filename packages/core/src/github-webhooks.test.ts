import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { githubConnections, githubWebhookDeliveries } from "./db/schema.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  AshlogError,
  addGitHubConnection,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  DEFAULT_PERSON,
  disableGitHubWebhooks,
  enableGitHubWebhooks,
  ephemeralSecretBox,
  type GitHubChange,
  type GitHubConnectionContext,
  getIssue,
  listGitHubConnections,
  onGitHubChange,
  receiveGitHubWebhook,
  removeGitHubConnection,
  startPullRequestPoller,
  updateWatchedRepo,
  watchRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
const T0 = new Date("2027-01-01T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const MINUTE = 60_000;
const publicUrl = "https://ashlog.example.com";

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
});
afterAll(() => github.close());

let count = 0;
/** Board ASH with two issues, watching a fresh repo that an App connection reaches. */
async function setup() {
  const repo = `Octo/hooks${++count}`;
  github.addRepo(repo);
  const token = `ghp_hooks${count}`;
  github.addToken(token, { login: "octo", repos: [repo] });
  const db = createTestDatabase();
  const ctx: GitHubConnectionContext = { box: ephemeralSecretBox(), apiUrl: github.url };
  const { id } = await addGitHubConnection(db, ctx, person, { token }, T0);
  // An App reads the repo the same way; the manifest flow has its own tests.
  // Only its credential differs, so the token stands in for it.
  db.update(githubConnections)
    .set({ kind: "app", appId: 1, appSlug: "ashlog", appUrl: "https://x/apps/ashlog", keyBox: "" })
    .where(eq(githubConnections.id, id))
    .run();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  watchRepo(db, person, "ASH", { repo }, T0);
  createIssue(db, person, "ASH", { type: "task", title: "One" }, T0);
  const changes: GitHubChange[] = [];
  onGitHubChange(db, (change) => changes.push(change));
  const on = (input = {}) => enableGitHubWebhooks(db, ctx, person, id, { publicUrl, ...input }, T0);
  const deliver = (
    event: string,
    payload: unknown,
    secret: string,
    overrides: { signature?: string | undefined; now?: Date } = {},
  ) => {
    const { body, headers } = github.delivery(event, payload, secret);
    return receiveGitHubWebhook(
      db,
      ctx,
      {
        signature: headers["x-hub-signature-256"],
        event,
        body: async () => new TextEncoder().encode(body),
        ...("signature" in overrides ? { signature: overrides.signature } : {}),
      },
      overrides.now ?? T0,
    );
  };
  const last = () => listGitHubConnections(db, person)[0]?.webhooks?.lastDelivery;
  return { db, ctx, id, repo, changes, on, deliver, last };
}

async function codeOf(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
}

const pullEvent = (repo: string, number: number, extra = {}) => ({
  action: "opened",
  repository: { full_name: repo },
  pull_request: { number },
  ...extra,
});

describe("turning webhooks on and off", () => {
  it("makes a secret, returned once and sealed, and gives the URL to paste", async () => {
    const { db, on } = await setup();
    expect(listGitHubConnections(db, person)[0]?.webhooks).toBeNull();
    const { connection, secret } = on({ publicUrl: `${publicUrl}/` });
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(connection.webhooks).toEqual({
      url: `${publicUrl}/github/webhooks`,
      lastDelivery: null,
    });
    expect(JSON.stringify(connection)).not.toContain(secret);
    expect(JSON.stringify(db.select().from(githubConnections).all())).not.toContain(secret);
  });

  it("keeps the secret when only the URL changes, and replaces it when asked", async () => {
    const { repo, on, deliver, last } = await setup();
    const first = on().secret as string;
    await deliver("pull_request", pullEvent(repo, 1), first);
    const moved = on({ publicUrl: "https://new.example.com" });
    expect(moved.secret).toBeNull();
    expect(moved.connection.webhooks?.url).toBe("https://new.example.com/github/webhooks");
    expect(last()).not.toBeNull();
    const second = on({ newSecret: true }).secret as string;
    expect(second).not.toBe(first);
    expect(last()).toBeNull();
    expect(await codeOf(() => deliver("pull_request", pullEvent(repo, 2), first))).toBe(
      "webhook_refused",
    );
    expect(await deliver("pull_request", pullEvent(repo, 3), second)).toBe("accepted");
  });

  it("refuses deliveries once off, and removing the connection drops its deliveries", async () => {
    const { db, id, repo, on, deliver } = await setup();
    const secret = on().secret as string;
    await deliver("pull_request", pullEvent(repo, 1), secret);
    expect(disableGitHubWebhooks(db, person, id).webhooks).toBeNull();
    expect(await codeOf(() => deliver("pull_request", pullEvent(repo, 2), secret))).toBe(
      "webhook_refused",
    );
    removeGitHubConnection(db, person, id);
    expect(db.select().from(githubWebhookDeliveries).all()).toEqual([]);
  });

  it("takes only an https origin, an App connection and a person", async () => {
    const { db, ctx, id, on } = await setup();
    for (const bad of ["http://ashlog.example.com", `${publicUrl}/x`, `${publicUrl}?a`, "nope"]) {
      expect(await codeOf(() => on({ publicUrl: bad })), bad).toBe("validation_failed");
    }
    expect(await codeOf(() => enableGitHubWebhooks(db, ctx, agent, id, { publicUrl }))).toBe(
      "person_only",
    );
    expect(await codeOf(() => disableGitHubWebhooks(db, agent, id))).toBe("person_only");
    const token = "ghp_plain";
    github.addToken(token, { login: "octo", repos: [] });
    const plain = await addGitHubConnection(db, ctx, person, { token });
    expect(plain.webhooks).toBeNull();
    expect(await codeOf(() => enableGitHubWebhooks(db, ctx, person, plain.id, { publicUrl }))).toBe(
      "github_app_refused",
    );
  });
});

describe("receiving a delivery", () => {
  it("drops unsigned and wrongly signed deliveries without a trace", async () => {
    const { repo, changes, on, deliver, last } = await setup();
    const secret = on().secret as string;
    const event = pullEvent(repo, 1);
    const other = github.delivery("pull_request", pullEvent(repo, 2), secret);
    const bad = [
      undefined,
      "",
      "sha256=",
      `sha256=${"0".repeat(64)}`,
      `sha1=${"0".repeat(40)}`,
      // A good signature, of another body.
      other.headers["x-hub-signature-256"],
    ];
    for (const signature of bad) {
      expect(await codeOf(() => deliver("pull_request", event, secret, { signature }))).toBe(
        "webhook_refused",
      );
    }
    expect(await codeOf(() => deliver("pull_request", event, "guess"))).toBe("webhook_refused");
    expect(changes).toEqual([]);
    expect(last()).toBeNull();
  });

  it("does not read the body when no signature could match", async () => {
    const { db, ctx, on } = await setup();
    const body = vi.fn(async () => new Uint8Array());
    const signature = `sha256=${"0".repeat(64)}`;
    const event = "status";
    // Webhooks are off everywhere.
    expect(await codeOf(() => receiveGitHubWebhook(db, ctx, { signature, event, body }))).toBe(
      "webhook_refused",
    );
    on();
    await codeOf(() => receiveGitHubWebhook(db, ctx, { signature: undefined, event, body }));
    expect(body).not.toHaveBeenCalled();
  });

  it("drops a body it took before, whatever its headers, and forgets it after 30 days", async () => {
    const { db, repo, changes, on, deliver, last } = await setup();
    const secret = on().secret as string;
    const event = pullEvent(repo, 1);
    expect(await deliver("pull_request", event, secret)).toBe("accepted");
    const later = { now: at(MINUTE) };
    expect(await deliver("pull_request", event, secret, later)).toBe("replayed");
    expect(await deliver("pull_request_review", event, secret, later)).toBe("replayed");
    expect(changes).toHaveLength(1);
    expect(last()).toEqual({ at: T0.toISOString(), event: "pull_request", repo });

    await deliver("pull_request", pullEvent(repo, 2), secret, { now: at(31 * 24 * 60 * MINUTE) });
    expect(db.select().from(githubWebhookDeliveries).all()).toHaveLength(1);
  });

  it("announces what each event is about, and only notes the others", async () => {
    const { repo, changes, on, deliver, last } = await setup();
    const secret = on().secret as string;
    const repository = { full_name: repo };
    await deliver("pull_request", pullEvent(repo, 4), secret);
    await deliver("pull_request_review", pullEvent(repo, 4, { action: "submitted" }), secret);
    await deliver("check_suite", { repository, check_suite: { head_sha: "a1" } }, secret);
    await deliver("check_run", { repository, check_run: { head_sha: "a2" } }, secret);
    await deliver("status", { repository, sha: "a3" }, secret);
    expect(changes).toEqual([
      { repo, number: 4 },
      { repo, number: 4 },
      { repo, sha: "a1" },
      { repo, sha: "a2" },
      { repo, sha: "a3" },
    ]);
    await deliver("ping", { zen: "Keep it logically awesome." }, secret);
    await deliver("pull_request", { repository, pull_request: { number: "../x" } }, secret);
    expect(changes).toHaveLength(5);
    expect(last()).toMatchObject({ event: "pull_request", repo });
  });
});

describe("the poller with webhooks", () => {
  // The App's credential would be an installation token; these connections read as a token.
  const asToken = (db: ReturnType<typeof createTestDatabase>) =>
    db.update(githubConnections).set({ kind: "token", tokenType: "classic" }).run();
  const pull = (number: number, fields = {}) => ({
    number,
    title: "ASH-1 jump",
    body: "",
    head: { ref: "jump", sha: `sha${number}` },
    user: { login: "octo" },
    ...fields,
  });

  it("reads the pull request, its CI and reviews at once on a delivery", async () => {
    const { db, ctx, repo, on, deliver } = await setup();
    const secret = on().secret as string;
    asToken(db);
    const errors: unknown[] = [];
    const stop = startPullRequestPoller(db, ctx, { onError: (e) => errors.push(e) });
    const polled = () => github.requests.filter((r) => r.path.includes(`${repo}/pulls?`)).length;
    // The first poll is over: the next one is a minute away.
    await vi.waitFor(() => expect(polled()).toBe(2));
    const linked = () => getIssue(db, "ASH-1").linkedPullRequests[0];

    github.addPull(repo, pull(7));
    github.addCheckRun(repo, "sha7", { name: "unit", status: "in_progress", conclusion: null });
    await deliver("pull_request", pullEvent(repo.toLowerCase(), 7), secret);
    await vi.waitFor(() =>
      expect(linked()).toMatchObject({ number: 7, state: "open", ci: { state: "pending" } }),
    );

    github.addStatus(repo, "sha7", { context: "lint", state: "failure" });
    const status = { repository: { full_name: repo }, sha: "sha7" };
    await deliver("status", status, secret);
    await vi.waitFor(() =>
      expect(linked()?.ci).toMatchObject({ state: "failing", failing: ["lint"] }),
    );

    github.addReview(repo, 7, {
      state: "CHANGES_REQUESTED",
      user: { login: "octo" },
      html_url: "https://github.com/x",
      submitted_at: T0.toISOString(),
    });
    await deliver("pull_request_review", pullEvent(repo, 7, { action: "submitted" }), secret);
    await vi.waitFor(() => expect(getIssue(db, "ASH-1").needsRework).toBe(true));

    github.addPull(repo, pull(7, { state: "closed", merged_at: T0.toISOString() }));
    await deliver("pull_request", pullEvent(repo, 7, { action: "closed" }), secret);
    await vi.waitFor(() => expect(linked()?.state).toBe("merged"));
    expect(polled()).toBe(2);
    await stop();
    expect(errors).toEqual([]);

    // Stopped: a delivery is still taken, but nobody reads.
    const before = github.requests.length;
    await deliver("pull_request", pullEvent(repo, 7, { action: "edited" }), secret);
    expect(github.requests.length).toBe(before);
  });

  it("joins refreshes that wait, and skips repos no board watches", async () => {
    const { db, ctx, repo } = await setup();
    asToken(db);
    github.addPull(repo, pull(3));
    const poller = createPullRequestPoller(db, ctx, { clock: () => T0 });
    const reads = () => github.requests.filter((r) => r.path.endsWith(`${repo}/pulls/3`)).length;
    const polling = poller.poll();
    await Promise.all([1, 2, 3].map(() => poller.refresh({ repo, number: 3 })));
    await polling;
    expect(reads()).toBe(1);
    const before = github.requests.length;
    const none = await poller.refresh({ repo: "octo/unwatched", number: 1 });
    expect(none).toMatchObject({ synced: 0, failed: [] });
    expect(github.requests.length).toBe(before);
    // One GitHub does not know is reported, and the poller goes on.
    const lost = await poller.refresh({ repo, number: 999 });
    expect(lost.failed).toMatchObject([{ list: `${repo}#999` }]);
    expect((await poller.refresh({ repo, number: 3 })).failed).toEqual([]);
  });

  it("tries again soon when a reconcile or the read after a delivery fails", async () => {
    const { db, ctx, repo, on, deliver } = await setup();
    let now = T0;
    const poller = createPullRequestPoller(db, ctx, { clock: () => now });
    await deliver("pull_request", pullEvent(repo, 1), on().secret as string);
    asToken(db);
    github.respondOnce({ status: 502 });
    expect((await poller.poll()).failed).toMatchObject([{ list: `${repo} open` }]);
    now = at(MINUTE);
    expect((await poller.poll()).polled).toEqual([`${repo} open`]);
    now = at(2 * MINUTE);
    expect((await poller.poll()).polled).toEqual([]);
    github.respondOnce({ status: 502 });
    expect((await poller.refresh({ repo, number: 1 })).failed).toHaveLength(1);
    expect((await poller.poll()).polled).toEqual([`${repo} open`]);
  });

  it("notes a broken connection on the poll after a delivery it could not read", async () => {
    const { db, ctx, repo, on, deliver } = await setup();
    const poller = createPullRequestPoller(db, ctx, { clock: () => T0 });
    await deliver("pull_request", pullEvent(repo, 1), on().secret as string);
    asToken(db);
    await poller.poll();
    github.revokeToken(`ghp_hooks${count}`);
    expect((await poller.refresh({ repo, number: 1 })).failed).toHaveLength(1);
    await poller.poll();
    expect(listGitHubConnections(db, person)[0]?.failure).toMatchObject({ code: "token_refused" });
  });

  it("polls every 10 minutes once deliveries arrive, and at its usual pace before and after", async () => {
    const { db, ctx, id, repo, on, deliver } = await setup();
    let now = T0;
    const poller = createPullRequestPoller(db, ctx, { clock: () => now });
    const polledAt = async (minutes: number) => {
      now = at(minutes * MINUTE);
      const { polled, failed } = await poller.poll();
      expect(failed).toEqual([]);
      return polled.map((list) => list.split(" ")[1]);
    };
    const secret = on().secret as string;
    asToken(db);
    expect(await polledAt(0)).toEqual(["open", "closed"]);
    // On, but nothing arrived; a ping does not count either.
    await deliver("ping", { zen: "x" }, secret);
    expect(await polledAt(1)).toEqual(["open"]);
    await deliver("pull_request", pullEvent(repo, 1), secret);
    expect(await polledAt(9.9)).toEqual([]);
    expect(await polledAt(10)).toEqual(["closed"]);
    expect(await polledAt(11)).toEqual(["open"]);
    expect(await polledAt(20)).toEqual(["closed"]);
    expect(await polledAt(21)).toEqual(["open"]);
    db.update(githubConnections).set({ kind: "app", tokenType: null }).run();
    disableGitHubWebhooks(db, person, id, now);
    asToken(db);
    // Turning them off changes the connection, so both lists are read at once.
    expect(await polledAt(22)).toEqual(["open", "closed"]);
    expect(await polledAt(23)).toEqual(["open"]);
  });

  it("files a CI failure on the tick after its delivery, else on the 10-minute reconcile", async () => {
    const { db, ctx, repo, on, deliver } = await setup();
    updateWatchedRepo(db, person, "ASH", repo, { reportCi: true });
    github.setBranch(repo, "main", "c1");
    // The open pull request 5 is linked, so its CI is no news of the default branch.
    github.addPull(repo, pull(5));
    let now = T0;
    const poller = createPullRequestPoller(db, ctx, { clock: () => now });
    const reportsAt = async (minutes: number) => {
      now = at(minutes * MINUTE);
      const { polled, failed } = await poller.poll();
      expect(failed).toEqual([]);
      return polled.includes(`${repo} CI`);
    };
    const secret = on().secret as string;
    await deliver("pull_request", pullEvent(repo, 5), secret);
    asToken(db);
    expect(await reportsAt(0)).toBe(true);
    expect(await reportsAt(5)).toBe(false);

    github.addWorkflowRun(repo, { workflow: "CI", ref: "main", sha: "c1", jobs: { a: "failure" } });
    await poller.refresh({ repo, sha: pull(5).head.sha });
    expect(await reportsAt(6)).toBe(false);
    await poller.refresh({ repo, sha: "c1" });
    expect(await reportsAt(6.1)).toBe(true);
    expect(getIssue(db, "ASH-2").title).toContain("CI");
    // One delivery, one report; the next is the reconcile.
    expect(await reportsAt(7)).toBe(false);
    expect(await reportsAt(16)).toBe(false);
    expect(await reportsAt(16.1)).toBe(true);
  });
});
