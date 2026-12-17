import { createBoard, createIssue, createTestDatabase, DEFAULT_PERSON } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

function setup(options: { heartbeatMs?: number } = {}) {
  const db = createTestDatabase();
  const app = testApp(db, options);
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
  createBoard(db, DEFAULT_PERSON, { key: "OPS", name: "Ops" });
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Build it" });
  createIssue(db, DEFAULT_PERSON, "OPS", { type: "task", title: "Run it" });
  return app;
}

/** Opens a board's stream and reads it until `until` matches what came so far. */
async function open(app: ReturnType<typeof setup>, key: string) {
  const res = await app.request(`/boards/${key}/events`);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = "";
  const readUntil = async (until: RegExp) => {
    while (!until.test(text)) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`stream ended: ${text}`);
      text += decoder.decode(value);
    }
    return text;
  };
  await readUntil(/: connected\n\n/);
  return { res, readUntil, close: () => reader.cancel() };
}

describe("live updates over HTTP", () => {
  it("GET /boards/{key}/events streams the board's changes as named events", async () => {
    const app = setup();
    const stream = await open(app, "ASH");
    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get("content-type")).toBe("text/event-stream");
    await app.request("/issues/OPS-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Another board" }),
    });
    await app.request("/issues/ASH-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Build it well" }),
    });
    const text = await stream.readUntil(/event: issue\.changed/);
    expect(text).toContain('event: issue.changed\ndata: {"issueKey":"ASH-1"}\n\n');
    expect(text).toContain("retry: 2000");
    expect(text).not.toContain("OPS-1");
    await stream.close();
  });

  it("sends a heartbeat comment while quiet", async () => {
    const stream = await open(setup({ heartbeatMs: 10 }), "ASH");
    expect(await stream.readUntil(/: heartbeat\n\n/)).toContain(": heartbeat");
    await stream.close();
  });

  it("refuses a request without a token", async () => {
    const res = await setup().request("/boards/ASH/events", {
      headers: { authorization: "Bearer nope" },
    });
    expect(res.status).toBe(401);
    const bare = await setup().request("/boards/ASH/events", { headers: { authorization: "" } });
    expect(bare.status).toBe(401);
  });

  it("answers 404 for a board that does not exist", async () => {
    const res = await setup().request("/boards/NOPE/events");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("not_found");
  });
});
