import { createTestDatabase } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

async function setup() {
  const app = createApp({ db: createTestDatabase() });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
  return send;
}

describe("issues over HTTP", () => {
  it("POST creates an issue with the next key, at Needs triage", async () => {
    const send = await setup();
    const res = await send("POST", "/boards/ash/issues", { type: "story", title: "Board view" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      key: "ASH-1",
      type: "story",
      title: "Board view",
      description: "",
      readiness: "needs_triage",
      version: 1,
    });
    const second = await send("POST", "/boards/ASH/issues", { type: "bug", title: "Crash" });
    expect(await second.json()).toMatchObject({ key: "ASH-2" });
  });

  it("POST refuses a bad ticket type and an unknown board", async () => {
    const send = await setup();
    const bad = await send("POST", "/boards/ASH/issues", { type: "feature", title: "x" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
    const missing = await send("POST", "/boards/NOPE/issues", { type: "task", title: "x" });
    expect(missing.status).toBe(404);
  });

  it("GET finds an issue by key, ignoring case, or by id", async () => {
    const send = await setup();
    const res = await send("POST", "/boards/ASH/issues", { type: "task", title: "T" });
    const created = (await res.json()) as { id: number };
    expect(await (await send("GET", "/issues/ash-1")).json()).toEqual(created);
    expect(await (await send("GET", `/issues/${created.id}`)).json()).toEqual(created);
    const missing = await send("GET", "/issues/ASH-9");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });
  });

  it("PATCH updates fields, and a stale if_version gets 409 with the current issue", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "task", title: "One" });
    const ok = await send("PATCH", "/issues/ASH-1", { title: "Two", if_version: 1 });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ title: "Two", version: 2 });
    const stale = await send("PATCH", "/issues/ASH-1", { title: "Three", if_version: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: "conflict",
      current: { key: "ASH-1", title: "Two", version: 2 },
    });
  });
});
