import { createHmac } from "node:crypto";
import {
  createPullRequestPoller,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  onGitHubChange,
} from "@ashlog/core";
import { type FakeGitHub, startFakeGitHub } from "@ashlog/core/github-fake";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { testApp } from "./test-app.ts";

const FINE = "github_pat_11AAserver";
const CLASSIC = "ghp_server0123456789";
const box = ephemeralSecretBox();
let github: FakeGitHub;

beforeAll(async () => {
  github = await startFakeGitHub();
  github.addRepo("octo/game");
  github.addToken(FINE, {
    login: "octo",
    expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    repos: ["octo/game"],
  });
  github.addToken(CLASSIC, { login: "octo", repos: ["octo/game"], permissions: { push: true } });
  github.addToken("github_pat_11AAwrites", {
    login: "octo",
    expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    repos: ["octo/game"],
    permissions: { admin: true },
  });
});
afterAll(() => github.close());

function setup() {
  const db = createTestDatabase();
  const app = testApp(db, { githubApiUrl: github.url, channels: { box } });
  const send = (method: string, path: string, body?: unknown, headers = {}) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { db, send, ctx: { box, apiUrl: github.url } };
}

describe("GitHub connections over HTTP", () => {
  it("shows a failing connection and the pull request it no longer syncs", async () => {
    const { db, ctx, send } = setup();
    const token = "github_pat_11AAbreaks";
    const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    github.addToken(token, { login: "octo", expiresAt, repos: ["octo/game"] });
    github.addPull("octo/game", { number: 1, title: "ASH-1", head: { ref: "x", sha: "s1" } });
    await send("POST", "/github/connections", { token });
    await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "One" });
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    let now = new Date();
    const poller = createPullRequestPoller(db, ctx, { clock: () => now });
    await poller.poll();
    const synced = now.toISOString();
    github.revokeToken(token);
    now = new Date(now.getTime() + 60_000);
    await poller.poll();

    const list = (await (await send("GET", "/github/connections")).json()) as {
      connections: unknown[];
    };
    expect(list.connections[0]).toMatchObject({
      lastSyncedAt: synced,
      failure: { code: "token_refused", since: now.toISOString() },
    });
    const issue = (await (await send("GET", "/issues/ASH-1")).json()) as {
      linkedPullRequests: unknown[];
    };
    expect(issue.linkedPullRequests).toMatchObject([{ state: "open", notSyncedSince: synced }]);
  });

  it("adds, lists, replaces and removes a token connection without returning the token", async () => {
    const { send } = setup();
    const added = await send("POST", "/github/connections", { token: CLASSIC });
    expect(added.status).toBe(201);
    const connection = (await added.json()) as { id: number; warnings: { code: string }[] };
    expect(connection).toMatchObject({ account: "octo", tokenType: "classic", token: "********" });
    expect(connection).toMatchObject({ lastSyncedAt: null, failure: null });
    expect(connection.warnings.map((w) => w.code)).toEqual(["classic_token", "never_expires"]);

    const replaced = await send("PATCH", `/github/connections/${connection.id}`, { token: FINE });
    expect(replaced.status).toBe(200);
    expect(await replaced.json()).toMatchObject({ tokenType: "fine_grained", warnings: [] });

    const list = await send("GET", "/github/connections");
    const text = await list.text();
    expect(JSON.parse(text).connections).toHaveLength(1);
    expect(text).not.toContain(FINE);
    expect(text).not.toContain(CLASSIC);

    expect((await send("DELETE", `/github/connections/${connection.id}`)).status).toBe(204);
    expect((await send("DELETE", `/github/connections/${connection.id}`)).status).toBe(404);
  });

  it("refuses a fine-grained token with write permissions", async () => {
    const { send } = setup();
    const res = await send("POST", "/github/connections", { token: "github_pat_11AAwrites" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "github_token_refused",
      message: expect.stringContaining("can write to octo/game"),
    });
  });

  it("turns write-back on and off", async () => {
    const { send } = setup();
    const { id } = (await (await send("POST", "/github/connections", { token: FINE })).json()) as {
      id: number;
    };
    const path = `/github/connections/${id}/write-back`;
    const on = await send("PATCH", path, { comments: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({
      writeBack: { comments: { enabled: true }, statuses: { enabled: false } },
    });
    const off = await send("PATCH", path, { comments: false });
    expect(await off.json()).toMatchObject({ writeBack: { comments: { enabled: false } } });
    expect((await send("PATCH", path, {})).status).toBe(400);
    expect((await send("PATCH", "/github/connections/99/write-back", {})).status).toBe(400);
    const missing = await send("PATCH", "/github/connections/99/write-back", { statuses: true });
    expect(missing.status).toBe(404);
  });

  it("refuses agent tokens", async () => {
    const { db, send } = setup();
    const { secret } = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "b", agent: "x" });
    const auth = { authorization: `Bearer ${secret}` };
    const run = await send(
      "POST",
      "/runs",
      { harness: "test", host: "h", sessionLink: "https://claude.ai/s/1" },
      auth,
    );
    const { id } = (await run.json()) as { id: number };
    const res = await send("GET", "/github/connections", undefined, {
      ...auth,
      "ashlog-run": String(id),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "person_only" });
  });
});

describe("GitHub App connections over HTTP", () => {
  it("creates, converts and checks the install of an App, keeping its secrets in", async () => {
    const { send } = setup();
    github.addRepo("octo/site");
    const started = await send("POST", "/github/app-manifests", {
      origin: "http://127.0.0.1:3000",
    });
    expect(started.status).toBe(201);
    const { state, postUrl, manifest } = (await started.json()) as {
      state: string;
      postUrl: string;
      manifest: Record<string, unknown>;
    };
    const onGitHub = await fetch(postUrl, {
      method: "POST",
      body: new URLSearchParams({ manifest: JSON.stringify(manifest) }),
      redirect: "manual",
    });
    const code = new URL(onGitHub.headers.get("location") ?? "").searchParams.get("code");

    // The conversion needs a person's token like every other route.
    const anonymous = await send(
      "POST",
      `/github/app-manifests/${state}/conversion`,
      { code },
      {
        authorization: "",
      },
    );
    expect(anonymous.status).toBe(401);

    const converted = await send("POST", `/github/app-manifests/${state}/conversion`, { code });
    expect(converted.status).toBe(201);
    const app = (await converted.json()) as { id: number; app: { installUrl: string } };
    expect(app).toMatchObject({ kind: "app", token: null, app: { installed: false } });
    const again = await send("POST", `/github/app-manifests/${state}/conversion`, { code });
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ code: "github_app_refused" });

    await fetch(app.app.installUrl, { redirect: "manual" });
    const checked = await send("POST", `/github/connections/${app.id}/check-install`);
    expect(checked.status).toBe(200);
    const text = await checked.text();
    expect(JSON.parse(text)).toMatchObject({ app: { installed: true } });
    expect(JSON.parse(text).repos).toContain("octo/site");
    expect(text).not.toContain("PRIVATE KEY");
    expect(await (await send("GET", "/github/connections")).text()).not.toContain("PRIVATE KEY");
  });
});

describe("GitHub webhooks over HTTP", () => {
  /** An App connection made through the API, and a post without any token. */
  async function withApp() {
    const { db, send } = setup();
    const started = await send("POST", "/github/app-manifests", {
      origin: "http://127.0.0.1:3000",
    });
    const { state, postUrl, manifest } = (await started.json()) as {
      state: string;
      postUrl: string;
      manifest: Record<string, unknown>;
    };
    const onGitHub = await fetch(postUrl, {
      method: "POST",
      body: new URLSearchParams({ manifest: JSON.stringify(manifest) }),
      redirect: "manual",
    });
    const code = new URL(onGitHub.headers.get("location") ?? "").searchParams.get("code");
    const converted = await send("POST", `/github/app-manifests/${state}/conversion`, { code });
    const { id } = (await converted.json()) as { id: number };
    // createApp, not testApp: GitHub sends no token.
    const anonymous = createApp({ db, githubApiUrl: github.url, channels: { box } });
    const post = (body: string, headers: Record<string, string>) =>
      anonymous.request("/github/webhooks", { method: "POST", body, headers });
    return { db, send, post, path: `/github/connections/${id}/webhooks` };
  }

  it("turns on, takes a signed delivery without a token, drops the rest, turns off", async () => {
    const { db, send, post, path } = await withApp();
    const seen: unknown[] = [];
    onGitHubChange(db, (change) => seen.push(change));
    const payload = { repository: { full_name: "octo/game" }, pull_request: { number: 7 } };
    // Off: even GitHub is refused.
    const early = github.delivery("pull_request", payload, "x");
    expect((await post(early.body, early.headers)).status).toBe(401);

    const on = await send("PUT", path, { publicUrl: "https://ashlog.example.com" });
    expect(on.status).toBe(200);
    const { secret, connection } = (await on.json()) as { secret: string; connection: object };
    expect(connection).toMatchObject({
      webhooks: { url: "https://ashlog.example.com/github/webhooks", lastDelivery: null },
    });

    const { body, headers } = github.delivery("pull_request", payload, secret);
    const { "x-hub-signature-256": _, ...unsigned } = headers;
    const wrong = github.delivery("pull_request", payload, "guess").headers;
    for (const bad of [unsigned, wrong]) {
      const res = await post(body, bad);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "webhook_refused" });
    }
    expect((await post(`${body} `, headers)).status).toBe(401);
    expect(seen).toEqual([]);

    const taken = await post(body, headers);
    expect(taken.status).toBe(202);
    expect(await taken.json()).toEqual({ status: "accepted" });
    const again = await post(body, { ...headers, "x-github-delivery": "another" });
    expect(await again.json()).toEqual({ status: "replayed" });
    expect(seen).toEqual([{ repo: "octo/game", number: 7 }]);

    const list = await (await send("GET", "/github/connections")).text();
    expect(JSON.parse(list).connections[0].webhooks.lastDelivery).toMatchObject({
      event: "pull_request",
      repo: "octo/game",
    });
    expect(list).not.toContain(secret);

    const off = await send("DELETE", path);
    expect(await off.json()).toMatchObject({ webhooks: null });
    expect((await post(body, headers)).status).toBe(401);
  });

  it("refuses a signed body that is not JSON and one larger than GitHub sends", async () => {
    const { send, post, path } = await withApp();
    const on = await send("PUT", path, { publicUrl: "https://ashlog.example.com" });
    const { secret } = (await on.json()) as { secret: string };
    const signature = createHmac("sha256", secret).update("payload=x").digest("hex");
    const form = await post("payload=x", { "x-hub-signature-256": `sha256=${signature}` });
    expect(form.status).toBe(400);
    const big = await post("x", { "content-length": String(26 * 1024 * 1024) });
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ code: "payload_too_large" });
  });

  it("bad deliveries do not lock out people behind the same tunnel", async () => {
    const { send, post } = await withApp();
    for (let i = 0; i < 50; i++) await post("{}", {});
    expect(
      (await send("GET", "/github/connections", undefined, { authorization: "Bearer x" })).status,
    ).toBe(401);
  });
});
