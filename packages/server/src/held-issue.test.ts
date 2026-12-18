import { createTestDatabase, createToken, DEFAULT_PERSON, firstColumnId } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };
const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://claude.ai/s/1" };

async function setup() {
  const db = createTestDatabase();
  const app = testApp(db);
  const token = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "night-loop" });
  const person = (method: string, path: string, body: unknown) =>
    app.request(path, {
      method,
      headers: H,
      body: JSON.stringify(body),
    });
  await person("POST", "/boards", { key: "ASH", name: "Ashlog" });
  await person("POST", "/boards/ASH/issues", {
    type: "task",
    title: "Held",
    columnId: firstColumnId(db, "ASH", "todo"),
  });
  await person("POST", "/boards/ASH/issues", { type: "task", title: "Other" });
  await person("PATCH", "/issues/ASH-1", { readiness: "ready_for_agent" });
  const auth = { ...H, authorization: `Bearer ${token.secret}` };
  const runRes = await app.request("/runs", {
    method: "POST",
    headers: auth,
    body: JSON.stringify(start),
  });
  const run = String(((await runRes.json()) as { id: number }).id);
  const agent = (method: string, path: string, body: unknown) =>
    app.request(path, {
      method,
      headers: { ...auth, "ashlog-run": run },
      body: JSON.stringify(body),
    });
  await agent("POST", "/runs/claim-next", { boards: ["ASH"] });
  return { person, agent };
}

describe("the held-issue limit over HTTP", () => {
  it("lets an agent create a sub-issue under its held issue and mark it Ready for agent", async () => {
    const { agent } = await setup();
    const created = await agent("POST", "/boards/ASH/issues", {
      type: "task",
      title: "Split out the migration",
      parent: "ASH-1",
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ key: "ASH-3", parentKey: "ASH-1" });
    const ready = await agent("PATCH", "/issues/ASH-3", { readiness: "ready_for_agent" });
    expect(ready.status).toBe(200);
  });

  it("answers 403 outside_held_issue for another issue, but takes a comment on it", async () => {
    const { agent, person } = await setup();
    const res = await agent("PATCH", "/issues/ASH-2", { title: "Renamed" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "outside_held_issue",
      hint: expect.stringContaining("/issues/ASH-2/comments"),
    });
    const held = await agent("PATCH", "/issues/ASH-1", { readiness: "needs_info" });
    expect(held.status).toBe(403);
    const comment = await agent("POST", "/issues/ASH-2/comments", { body: "Typo in the title." });
    expect(comment.status).toBe(201);
    expect((await person("PATCH", "/issues/ASH-2", { title: "Renamed" })).status).toBe(200);
  });
});
