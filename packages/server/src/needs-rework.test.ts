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

describe("the Needs rework view over HTTP", () => {
  it("GET /needs-rework lists the issues with their pull requests, reviews and the total", async () => {
    const github = await startFakeGitHub();
    try {
      const url = "https://github.com/octo/game/pull/7";
      github.addRepo("octo/game");
      github.addToken("ghp_http", { login: "octo", expiresAt: null, repos: ["octo/game"] });
      github.addPull("octo/game", { number: 7, title: "ASH-1", head: { ref: "x", sha: "abc" } });
      github.addReview("octo/game", 7, {
        state: "CHANGES_REQUESTED",
        body: "Handle the empty list.",
        user: { login: "rev" },
        html_url: `${url}#r1`,
        submitted_at: "2027-01-01T00:00:00Z",
      });
      const db = createTestDatabase();
      const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
      await addGitHubConnection(db, ctx, DEFAULT_PERSON, { token: "ghp_http" });
      createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
      watchRepo(db, DEFAULT_PERSON, "ASH", { repo: "octo/game" });
      createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Jump" });
      await createPullRequestPoller(db, ctx).poll();

      const res = await testApp(db).request("/needs-rework");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        issues: [
          {
            key: "ASH-1",
            boardKey: "ASH",
            linkedPullRequests: [{ url, reviewDecision: "changes_requested", agent: null }],
            reviews: [{ pullRequest: url, author: "rev", body: "Handle the empty list." }],
          },
        ],
        total: 1,
        nextCursor: null,
      });
    } finally {
      await github.close();
    }
  });

  it("answers 400 for a bad cursor", async () => {
    const res = await testApp(createTestDatabase()).request("/needs-rework?cursor=nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "validation_failed" });
  });
});
