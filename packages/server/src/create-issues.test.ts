import { createTestDatabase, createToken, DEFAULT_PERSON, firstColumnId } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };

async function setup() {
  const db = createTestDatabase();
  const app = testApp(db);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: "POST",
      headers: { ...H, ...headers },
      body: JSON.stringify(body),
    });
  await post("/boards", { key: "ASH", name: "Ashlog" });
  return { db, app, post };
}

describe("POST /boards/{key}/issues/bulk", () => {
  it("creates the items and maps their temporary refs to keys", async () => {
    const { app, post } = await setup();
    const res = await post("/boards/ASH/issues/bulk", {
      issues: [
        { type: "epic", title: "Epic", ref: "epic" },
        { type: "task", title: "API", ref: "api", parent: "epic" },
        { type: "task", title: "UI", parent: "epic", blockedBy: ["api"] },
      ],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      created: [
        { ref: "epic", key: "ASH-1" },
        { ref: "api", key: "ASH-2" },
        { ref: null, key: "ASH-3" },
      ],
    });
    const ui = (await (await app.request("/issues/ASH-3")).json()) as Record<string, unknown>;
    expect(ui).toMatchObject({ parentKey: "ASH-1", blocked: true });
  });

  it("fails the whole call with an error naming the item, and writes nothing", async () => {
    const { app, post } = await setup();
    const res = await post("/boards/ASH/issues/bulk", {
      issues: [
        { type: "task", title: "A", ref: "a", blockedBy: ["b"] },
        { type: "task", title: "B", ref: "b", blockedBy: ["a"] },
      ],
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("link_cycle");
    expect(body.message).toContain('issues[1] (ref "b")');
    const list = (await (await app.request("/boards/ASH/issues")).json()) as { issues: unknown[] };
    expect(list.issues).toEqual([]);
  });

  it("refuses 0 and 51 items", async () => {
    const { post } = await setup();
    const empty = await post("/boards/ASH/issues/bulk", { issues: [] });
    expect(empty.status).toBe(400);
    const many = Array.from({ length: 51 }, (_, i) => ({ type: "task", title: `T${i}` }));
    expect((await post("/boards/ASH/issues/bulk", { issues: many })).status).toBe(400);
  });

  it("holds an agent to its held issue", async () => {
    const { db, app, post } = await setup();
    await post("/boards/ASH/issues", {
      type: "task",
      title: "Held",
      columnId: firstColumnId(db, "ASH", "todo"),
    });
    await app.request("/issues/ASH-1", {
      method: "PATCH",
      headers: H,
      body: JSON.stringify({ readiness: "ready_for_agent" }),
    });
    const token = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" });
    const auth = { authorization: `Bearer ${token.secret}` };
    const run = (await (
      await post("/runs", { harness: "cc", host: "cloud", sessionLink: "https://s/1" }, auth)
    ).json()) as { id: number };
    const asAgent = { ...auth, "ashlog-run": String(run.id) };
    await post("/runs/claim-next", { boards: ["ASH"] }, asAgent);
    const ok = await post(
      "/boards/ASH/issues/bulk",
      { issues: [{ type: "task", title: "Part", parent: "ASH-1" }] },
      asAgent,
    );
    expect(ok.status).toBe(201);
    const refused = await post(
      "/boards/ASH/issues/bulk",
      { issues: [{ type: "task", title: "Loose" }] },
      asAgent,
    );
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "outside_held_issue" });
  });
});
