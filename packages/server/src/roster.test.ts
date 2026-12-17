import {
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  firstColumnId,
  updateIssue,
} from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const start = { harness: "Claude Code", host: "mac", sessionLink: "https://claude.ai/s/1" };

describe("roster over HTTP", () => {
  it("GET /roster lists every agent with its run, state and held issue", async () => {
    const db = createTestDatabase();
    const app = testApp(db);
    createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
    createIssue(db, DEFAULT_PERSON, "ASH", {
      type: "task",
      title: "Build it",
      columnId: firstColumnId(db, "ASH", "todo"),
    });
    updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" });
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: "b", agent: "idle-loop" });
    const night = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "night" });
    const auth = { authorization: `Bearer ${night.secret}`, "content-type": "application/json" };
    const run = (await (
      await app.request("/runs", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ ...start, model: "sonnet" }),
      })
    ).json()) as { id: number };
    const claimed = await app.request("/runs/claim-next", {
      method: "POST",
      headers: { ...auth, "ashlog-run": String(run.id) },
      body: JSON.stringify({ boards: ["ASH"] }),
    });
    expect(claimed.status).toBe(200);

    const res = await app.request("/roster");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      agents: [
        { agent: "idle-loop", state: null, run: null, heldIssue: null },
        {
          agent: "night",
          state: "working",
          run: { id: run.id, harness: "Claude Code", host: "mac", model: "sonnet" },
          heldIssue: { key: "ASH-1", title: "Build it", modelTier: "standard" },
        },
      ],
    });
  });
});
