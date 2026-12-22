import { createTestDatabase, createToken, DEFAULT_PERSON } from "@ashlog/core";
import { type FakeGitHub, startFakeGitHub } from "@ashlog/core/github-fake";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const TOKEN = "github_pat_11AAwatch";
let github: FakeGitHub;

beforeAll(async () => {
  github = await startFakeGitHub();
  github.addRepo("octo/game");
  github.addRepo("octo/ashlog");
  github.addToken(TOKEN, {
    login: "octo",
    expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    repos: ["octo/game", "octo/ashlog"],
  });
});
afterAll(() => github.close());

async function setup() {
  const db = createTestDatabase();
  const app = testApp(db, { githubApiUrl: github.url });
  const send = (method: string, path: string, body?: unknown, headers = {}) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  expect((await send("POST", "/github/connections", { token: TOKEN })).status).toBe(201);
  expect((await send("POST", "/boards", { key: "ASH", name: "Ashlog" })).status).toBe(201);
  expect((await send("POST", "/boards", { key: "GAME", name: "Game" })).status).toBe(201);
  const repos = async (key = "ASH") =>
    (
      (await (await send("GET", `/boards/${key}/repos`)).json()) as {
        repos: { repo: string; isDefault: boolean }[];
      }
    ).repos.map((r) => `${r.repo}${r.isDefault ? "*" : ""}`);
  return { db, send, repos };
}

describe("watched repos over HTTP", () => {
  it("watches, moves the default and unwatches", async () => {
    const { send, repos } = await setup();
    const watched = await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    expect(watched.status).toBe(201);
    expect(await watched.json()).toMatchObject({ repo: "octo/game", isDefault: true });
    expect((await send("POST", "/boards/ASH/repos", { repo: "octo/ashlog" })).status).toBe(201);
    expect(await repos()).toEqual(["octo/game*", "octo/ashlog"]);

    const moved = await send("PATCH", "/boards/ASH/repos/octo/ashlog", { default: true });
    expect(moved.status).toBe(200);
    expect(await repos()).toEqual(["octo/game", "octo/ashlog*"]);

    expect((await send("DELETE", "/boards/ASH/repos/octo/ashlog")).status).toBe(204);
    expect(await repos()).toEqual(["octo/game*"]);
    expect((await send("DELETE", "/boards/ASH/repos/octo/ashlog")).status).toBe(404);
  });

  it("lets two boards watch the same repo", async () => {
    const { send, repos } = await setup();
    expect((await send("POST", "/boards/ASH/repos", { repo: "octo/game" })).status).toBe(201);
    expect((await send("POST", "/boards/GAME/repos", { repo: "octo/game" })).status).toBe(201);
    expect(await repos("ASH")).toEqual(["octo/game*"]);
    expect(await repos("GAME")).toEqual(["octo/game*"]);
  });

  it("refuses a repo no connection reaches, and a repo watched twice", async () => {
    const { send } = await setup();
    const unreachable = await send("POST", "/boards/ASH/repos", { repo: "octo/secret" });
    expect(unreachable.status).toBe(400);
    expect(await unreachable.json()).toMatchObject({ code: "repo_not_reachable" });
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    const twice = await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    expect(twice.status).toBe(409);
  });

  it("lets agent tokens read but not change watched repos", async () => {
    const { db, send } = await setup();
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    const { secret } = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "b", agent: "x" });
    const bearer = { authorization: `Bearer ${secret}` };
    const run = await send(
      "POST",
      "/runs",
      { harness: "test", host: "h", sessionLink: "https://claude.ai/s/1" },
      bearer,
    );
    const auth = { ...bearer, "ashlog-run": String(((await run.json()) as { id: number }).id) };
    expect((await send("GET", "/boards/ASH/repos", undefined, auth)).status).toBe(200);
    const refused = await send("POST", "/boards/ASH/repos", { repo: "octo/ashlog" }, auth);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "person_only" });
  });
});

describe("CI reporting over HTTP", () => {
  it("turns it on with an ignore list, and refuses a second board naming the first", async () => {
    const { send } = await setup();
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    await send("POST", "/boards/GAME/repos", { repo: "octo/game" });
    const on = await send("PATCH", "/boards/ASH/repos/octo/game", {
      reportCi: true,
      ciIgnore: ["codecov/*"],
    });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({
      repo: "octo/game",
      isDefault: true,
      reportCi: true,
      ciIgnore: ["codecov/*"],
      ciWarning: expect.stringContaining("Only commit statuses are visible"),
    });
    const second = await send("PATCH", "/boards/GAME/repos/octo/game", { reportCi: true });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      code: "ci_reporting_taken",
      message: "Board ASH already reports CI failures for octo/game.",
    });
    expect((await send("PATCH", "/boards/GAME/repos/octo/game", {})).status).toBe(400);
  });

  it("refuses agent tokens", async () => {
    const { db, send } = await setup();
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    const { secret } = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "b", agent: "x" });
    const bearer = { authorization: `Bearer ${secret}` };
    const run = await send(
      "POST",
      "/runs",
      { harness: "test", host: "h", sessionLink: "https://claude.ai/s/1" },
      bearer,
    );
    const auth = { ...bearer, "ashlog-run": String(((await run.json()) as { id: number }).id) };
    const refused = await send("PATCH", "/boards/ASH/repos/octo/game", { reportCi: true }, auth);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "person_only" });
  });
});

describe("issue repos over HTTP", () => {
  it("sets, inherits, marks unwatched and refuses repos the board does not watch", async () => {
    const { send } = await setup();
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    await send("POST", "/boards/ASH/repos", { repo: "octo/ashlog" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "Parent" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "Child", parent: "ASH-1" });
    const issue = async (ref: string) =>
      (await (await send("GET", `/issues/${ref}`)).json()) as object;
    expect(await issue("ASH-2")).toMatchObject({
      repos: [{ repo: "octo/game", watched: true }],
      reposSource: "board_default",
    });

    const set = await send("PATCH", "/issues/ASH-1", { repos: ["octo/ashlog"] });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ reposSource: "set" });
    expect(await issue("ASH-2")).toMatchObject({
      repos: [{ repo: "octo/ashlog", watched: true }],
      reposSource: "inherited",
    });

    await send("DELETE", "/boards/ASH/repos/octo/ashlog");
    expect(await issue("ASH-2")).toMatchObject({
      repos: [{ repo: "octo/ashlog", watched: false }],
    });

    const refused = await send("PATCH", "/issues/ASH-2", { repos: ["octo/secret"] });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "repo_not_watched" });
  });

  it("hands the effective repos to claim issue", async () => {
    const { send } = await setup();
    await send("POST", "/boards/ASH/repos", { repo: "octo/game" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "Work" });
    const claimed = await send("POST", "/issues/ASH-1/claim");
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({
      repos: [{ repo: "octo/game", watched: true }],
      reposSource: "board_default",
    });
  });
});
