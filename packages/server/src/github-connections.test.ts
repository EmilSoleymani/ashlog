import { createTestDatabase, createToken, DEFAULT_PERSON } from "@ashlog/core";
import { type FakeGitHub, startFakeGitHub } from "@ashlog/core/github-fake";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const FINE = "github_pat_11AAserver";
const CLASSIC = "ghp_server0123456789";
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
  const app = testApp(db, { githubApiUrl: github.url });
  const send = (method: string, path: string, body?: unknown, headers = {}) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { db, send };
}

describe("GitHub connections over HTTP", () => {
  it("adds, lists, replaces and removes a token connection without returning the token", async () => {
    const { send } = setup();
    const added = await send("POST", "/github/connections", { token: CLASSIC });
    expect(added.status).toBe(201);
    const connection = (await added.json()) as { id: number; warnings: { code: string }[] };
    expect(connection).toMatchObject({ account: "octo", tokenType: "classic", token: "********" });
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
