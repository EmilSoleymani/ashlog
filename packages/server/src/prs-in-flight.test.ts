import {
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  startRun,
  syncPullRequest,
} from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

function pull(number: number, body = "") {
  return {
    number,
    state: "open" as const,
    title: `Work ${number}`,
    body,
    head: { ref: `feature-${number}`, sha: `sha${number}` },
    user: { login: "octo" },
  };
}

describe("PRs in flight over HTTP", () => {
  it("GET /pull-requests/in-flight lists an unlinked pull request, and groups it once linked", async () => {
    const db = createTestDatabase();
    const app = testApp(db);
    createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
    createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Build it" });
    db.$client
      .prepare(
        "INSERT INTO watched_repos (board_id, repo, is_default, created_at) VALUES (1, 'octo/game', 1, '2027-01-01T00:00:00Z')",
      )
      .run();
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
    const run = startRun(
      db,
      { kind: "agent", id: "night-loop" },
      { harness: "Claude Code", host: "mac", sessionLink: "https://claude.ai/s/1" },
    );
    syncPullRequest(db, "octo/game", pull(7, `Ashlog-Run: ${run.id}`));

    const before = await app.request("/pull-requests/in-flight");
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      groups: [],
      unlinked: [{ repo: "octo/game", number: 7, state: "open", issues: [] }],
    });

    const link = await app.request("/issues/ASH-1/pull-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/octo/game/pull/7" }),
    });
    expect(link.status).toBe(200);

    expect(await (await app.request("/pull-requests/in-flight")).json()).toMatchObject({
      groups: [
        {
          agent: "night-loop",
          pullRequests: [{ number: 7, issues: [{ key: "ASH-1", title: "Build it" }] }],
        },
      ],
      unlinked: [],
    });
  });

  it("answers 401 without a token", async () => {
    const app = testApp(createTestDatabase());
    const res = await app.request("/pull-requests/in-flight", { headers: { authorization: "" } });
    expect(res.status).toBe(401);
  });
});
