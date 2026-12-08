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
  await send("POST", "/boards/ASH/issues", { type: "task", title: "One" });
  return send;
}

interface Page {
  activity: { action: string; actor: unknown; changes: unknown; issueKey: string | null }[];
  nextCursor: string | null;
}

describe("activity over HTTP", () => {
  it("GET /issues/{ref}/activity lists the issue's changes, newest first, as the default owner", async () => {
    const send = await setup();
    await send("PATCH", "/issues/ASH-1", { title: "Two" });
    const res = await send("GET", "/issues/ash-1/activity");
    expect(res.status).toBe(200);
    const page = (await res.json()) as Page;
    expect(page.nextCursor).toBeNull();
    expect(page.activity.map((a) => a.action)).toEqual(["issue.updated", "issue.created"]);
    expect(page.activity[0]).toMatchObject({
      issueKey: "ASH-1",
      actor: { kind: "person", id: "default" },
      changes: { title: { from: "One", to: "Two" } },
    });
    expect((await send("GET", "/issues/ASH-9/activity")).status).toBe(404);
  });

  it("GET /boards/{key}/activity includes board, column and issue changes", async () => {
    const send = await setup();
    await send("PATCH", "/boards/ASH", { name: "Ashlog v1" });
    await send("POST", "/boards/ASH/columns", { name: "QA", category: "in_review" });
    const res = await send("GET", "/boards/ASH/activity");
    expect(res.status).toBe(200);
    expect(((await res.json()) as Page).activity.map((a) => a.action)).toEqual([
      "column.added",
      "board.updated",
      "issue.created",
      "board.created",
    ]);
    expect((await send("GET", "/boards/NOPE/activity")).status).toBe(404);
  });

  it("pages with the cursor, and refuses a bad one", async () => {
    const send = await setup();
    for (let i = 0; i < 25; i++) await send("PATCH", "/issues/ASH-1", { title: `t${i}` });
    const first = (await (await send("GET", "/issues/ASH-1/activity")).json()) as Page;
    expect(first.activity).toHaveLength(25);
    const next = await send("GET", `/issues/ASH-1/activity?cursor=${first.nextCursor}`);
    const second = (await next.json()) as Page;
    expect(second.activity.map((a) => a.action)).toEqual(["issue.created"]);
    expect(second.nextCursor).toBeNull();
    const bad = await send("GET", "/issues/ASH-1/activity?cursor=nope");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
  });

  it("has no route to edit or delete activity", async () => {
    const send = await setup();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect((await send(method, "/issues/ASH-1/activity", {})).status).toBe(404);
      expect((await send(method, "/boards/ASH/activity", {})).status).toBe(404);
    }
  });
});
