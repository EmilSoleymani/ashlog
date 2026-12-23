import { createTestDatabase, createToken, DEFAULT_OWNER_ID, DEFAULT_PERSON } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

function setup() {
  const app = testApp();
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  return { app, send };
}

describe("POST /boards", () => {
  it("creates a board with the default owner", async () => {
    const { send } = setup();
    const res = await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      key: "ASH",
      name: "Ashlog",
      ownerId: DEFAULT_OWNER_ID,
    });
  });

  it("answers a bad key with board_key_invalid and a taken key with board_key_taken", async () => {
    const { send } = setup();
    const bad = await send("POST", "/boards", { key: "ash", name: "Ashlog" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "board_key_invalid", hint: expect.any(String) });

    await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    const taken = await send("POST", "/boards", { key: "ASH", name: "Again" });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: "board_key_taken" });
  });

  it("answers a missing name with validation_failed", async () => {
    const res = await setup().send("POST", "/boards", { key: "ASH" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "validation_failed" });
  });
});

describe("GET /boards", () => {
  it("lists boards oldest first", async () => {
    const { send } = setup();
    expect(await (await send("GET", "/boards")).json()).toEqual({ boards: [] });
    await send("POST", "/boards", { key: "KIN", name: "Kindling" });
    await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    const res = await send("GET", "/boards");
    expect(res.status).toBe(200);
    const { boards } = (await res.json()) as { boards: { key: string }[] };
    expect(boards.map((b) => b.key)).toEqual(["KIN", "ASH"]);
  });
});

describe("GET /boards/{key}", () => {
  it("gets a board by key, ignoring case, and 404s an unknown one", async () => {
    const { send } = setup();
    await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    const res = await send("GET", "/boards/ash");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ key: "ASH", name: "Ashlog" });
    const missing = await send("GET", "/boards/NOPE");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });
  });
});

describe("PATCH /boards/{key}", () => {
  it("renames a board but refuses to change its key", async () => {
    const { send } = setup();
    await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    const res = await send("PATCH", "/boards/ASH", { name: "Ashlog v1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ key: "ASH", name: "Ashlog v1" });

    const rekey = await send("PATCH", "/boards/ASH", { key: "ASHX" });
    expect(rekey.status).toBe(400);
    expect(await rekey.json()).toMatchObject({ code: "board_key_immutable" });
    expect(await (await send("GET", "/boards/ASHX")).json()).toMatchObject({ code: "not_found" });
  });

  it("turns done on merge off and on, refusing agent tokens and values that are not booleans", async () => {
    const db = createTestDatabase();
    const app = testApp(db);
    const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" });
    const send = (method: string, path: string, body: unknown, token?: string) =>
      app.request(path, {
        method,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    const made = await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    expect(await made.json()).toMatchObject({ doneOnMerge: true });
    const off = await send("PATCH", "/boards/ASH", { doneOnMerge: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ doneOnMerge: false, name: "Ashlog" });
    expect((await send("PATCH", "/boards/ASH", { doneOnMerge: "yes" })).status).toBe(400);
    const run = await send(
      "POST",
      "/runs",
      { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" },
      agent.secret,
    );
    const { id } = (await run.json()) as { id: number };
    const path = `/boards/ASH?run_id=${id}`;
    const byAgent = await send("PATCH", path, { doneOnMerge: true }, agent.secret);
    expect(byAgent.status).toBe(403);
    expect(await (await app.request("/boards/ASH")).json()).toMatchObject({ doneOnMerge: false });
  });

  it("sets stale and dead times, refusing dead not longer than stale and agent tokens", async () => {
    const db = createTestDatabase();
    const app = testApp(db);
    const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" });
    const patch = (body: unknown, token?: string) =>
      app.request("/boards/ASH", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    await app.request("/boards", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ASH", name: "Ashlog" }),
    });
    const res = await patch({ staleAfterMinutes: 30, deadAfterMinutes: 120 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ staleAfterMinutes: 30, deadAfterMinutes: 120 });
    const bad = await patch({ deadAfterMinutes: 30 });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
    const run = await app.request("/runs", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${agent.secret}` },
      body: JSON.stringify({ harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" }),
    });
    const { id } = (await run.json()) as { id: number };
    const byAgent = await app.request(`/boards/ASH?run_id=${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${agent.secret}` },
      body: JSON.stringify({ staleAfterMinutes: 5 }),
    });
    expect(byAgent.status).toBe(403);
    expect(await byAgent.json()).toMatchObject({ code: "person_only" });
  });
});

describe("GET /openapi.json", () => {
  it("serves the generated OpenAPI 3.1 document with the board routes", async () => {
    const res = await setup().send("GET", "/openapi.json");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/health", "/boards", "/boards/{key}"]),
    );
  });
});
