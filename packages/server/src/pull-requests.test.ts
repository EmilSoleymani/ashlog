import {
  addGitHubConnection,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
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

  it("answers 404 for one Ashlog does not hold and 400 for a bad number", async () => {
    const app = testApp();
    const missing = await app.request("/pull-requests/octo/game/7");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });
    expect((await app.request("/pull-requests/octo/game/x")).status).toBe(400);
  });
});
