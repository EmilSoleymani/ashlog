import { createTestDatabase, createToken, DEFAULT_PERSON } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };

async function setup() {
  const db = createTestDatabase();
  const app = testApp(db);
  const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: "POST",
      headers: { ...H, ...headers },
      body: body === undefined ? null : JSON.stringify(body),
    });
  await post("/boards", { key: "ASH", name: "Ashlog" });
  await post("/boards/ASH/issues", { type: "task", title: "One" });
  return { db, app, post };
}

describe("claims over HTTP", () => {
  it("POST /issues/{ref}/claim claims for the person and moves the issue to In progress", async () => {
    const { app, post } = await setup();
    const res = await post("/issues/ASH-1/claim");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      statusCategory: "in_progress",
      claim: { kind: "person", id: "default", runId: null, sessionLink: null },
    });
    const got = (await (await app.request("/issues/ASH-1")).json()) as { claim: unknown };
    expect(got.claim).toMatchObject({ kind: "person", id: "default" });
  });

  it("POST /issues/{ref}/release ends the claim; releasing again is issue_not_claimed", async () => {
    const { post } = await setup();
    await post("/issues/ASH-1/claim");
    const res = await post("/issues/ASH-1/release");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { claim: unknown }).claim).toBeNull();
    const again = await post("/issues/ASH-1/release");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "issue_not_claimed" });
  });

  it("refuses agent tokens with person_only", async () => {
    const { db, post } = await setup();
    const agent = createToken(db, DEFAULT_PERSON, {
      kind: "agent",
      name: "a",
      agent: "night-loop",
    });
    const auth = { authorization: `Bearer ${agent.secret}` };
    const run = (await (
      await post(
        "/runs",
        { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" },
        auth,
      )
    ).json()) as { id: number };
    for (const path of ["/issues/ASH-1/claim", "/issues/ASH-1/release"]) {
      const res = await post(path, undefined, { ...auth, "ashlog-run": String(run.id) });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "person_only" });
    }
  });
});
