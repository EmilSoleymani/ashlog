import {
  addGitHubConnection,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  firstColumnId,
  updateIssue,
  watchRepo,
} from "@ashlog/core";
import { startFakeGitHub } from "@ashlog/core/github-fake";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

describe("pull requests over HTTP", () => {
  it("answers the CI rollup on the pull request, the issue, the board view and issue rows", async () => {
    const github = await startFakeGitHub();
    try {
      github.addRepo("octo/game");
      github.addToken("ghp_http", { login: "octo", expiresAt: null, repos: ["octo/game"] });
      github.addPull("octo/game", {
        number: 7,
        title: "ASH-1 jump",
        head: { ref: "jump", sha: "abc" },
        user: { login: "octo" },
      });
      github.addCheckRun("octo/game", "abc", {
        name: "unit",
        status: "completed",
        conclusion: "failure",
      });
      const db = createTestDatabase();
      const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
      await addGitHubConnection(db, ctx, DEFAULT_PERSON, { token: "ghp_http" });
      createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
      watchRepo(db, DEFAULT_PERSON, "ASH", { repo: "octo/game" });
      createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Jump" });
      await createPullRequestPoller(db, ctx).poll();

      const app = testApp(db);
      const get = async (path: string) => (await app.request(path)).json();
      const pull = {
        repo: "octo/game",
        number: 7,
        state: "open",
        headSha: "abc",
        author: "octo",
        ci: { state: "failing", failing: ["unit"], statusesOnly: false },
      };
      expect(await get("/pull-requests/Octo/game/7")).toMatchObject(pull);
      const linkedPullRequests = [pull];
      expect(await get("/issues/ASH-1")).toMatchObject({ linkedPullRequests });
      expect(await get("/boards/ASH/issue-rows")).toMatchObject({ rows: [{ linkedPullRequests }] });
      expect(await get("/boards/ASH/board-view")).toMatchObject({
        rows: [{ cards: [{ linkedPullRequests }] }],
      });
    } finally {
      await github.close();
    }
  });

  it("filters on needs rework and hands it out first with its review", async () => {
    const github = await startFakeGitHub();
    try {
      github.addRepo("octo/game");
      github.addToken("ghp_http", { login: "octo", expiresAt: null, repos: ["octo/game"] });
      github.addPull("octo/game", {
        number: 7,
        title: "ASH-2 jump",
        head: { ref: "jump", sha: "abc" },
      });
      const url = "https://github.com/octo/game/pull/7";
      github.addReview("octo/game", 7, {
        state: "CHANGES_REQUESTED",
        user: { login: "rev" },
        body: "Too high.",
        html_url: `${url}#pullrequestreview-1`,
        submitted_at: "2027-01-01T00:00:00Z",
      });
      const db = createTestDatabase();
      const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
      await addGitHubConnection(db, ctx, DEFAULT_PERSON, { token: "ghp_http" });
      createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
      watchRepo(db, DEFAULT_PERSON, "ASH", { repo: "octo/game" });
      const todo = firstColumnId(db, "ASH", "todo");
      const inReview = firstColumnId(db, "ASH", "in_review");
      for (const [title, columnId] of [
        ["Fresh", todo],
        ["Jump", inReview],
      ] as const) {
        const { key } = createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title, columnId });
        updateIssue(db, DEFAULT_PERSON, key, { readiness: "ready_for_agent" });
      }
      await createPullRequestPoller(db, ctx).poll();

      const app = testApp(db);
      const get = async (path: string) => (await app.request(path)).json();
      expect(await get("/issues/ASH-2")).toMatchObject({ needsRework: true });
      const only = (key: string) => [expect.objectContaining({ key })];
      expect(await get("/boards/ASH/issues?needsRework=true")).toMatchObject({
        issues: only("ASH-2"),
      });
      expect(await get("/boards/ASH/issues?needsRework=false")).toMatchObject({
        issues: only("ASH-1"),
      });
      expect(await get("/boards/ASH/issue-rows?needsRework=true")).toMatchObject({
        rows: only("ASH-2"),
      });
      expect(await get("/search/issues?q=jump&needsRework=false")).toMatchObject({ issues: [] });
      expect((await app.request("/boards/ASH/issues?needsRework=maybe")).status).toBe(400);

      const token = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" });
      const headers = {
        "content-type": "application/json",
        authorization: `Bearer ${token.secret}`,
      };
      const post = (path: string, body: unknown, run = "") =>
        app.request(path, {
          method: "POST",
          headers: run ? { ...headers, "ashlog-run": run } : headers,
          body: JSON.stringify(body),
        });
      const started = await post("/runs", { harness: "h", host: "c", sessionLink: "https://s/1" });
      const { id } = (await started.json()) as { id: number };
      const claimed = await post("/runs/claim-next", { boards: ["ASH"] }, String(id));
      expect(await claimed.json()).toMatchObject({
        issue: { key: "ASH-2", statusCategory: "in_progress", pullRequests: [url] },
        reviews: [{ pullRequest: url, author: "rev", body: "Too high." }],
      });
    } finally {
      await github.close();
    }
  });

  it("answers 404 for one Ashlog does not hold and 400 for a bad number", async () => {
    const app = testApp();
    const missing = await app.request("/pull-requests/octo/game/7");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });
    expect((await app.request("/pull-requests/octo/game/x")).status).toBe(400);
  });
});
