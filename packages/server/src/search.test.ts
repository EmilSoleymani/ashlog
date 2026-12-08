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
  await send("POST", "/boards", { key: "GAME", name: "Game" });
  await send("POST", "/boards/ASH/issues", { type: "task", title: "Lantern shader" });
  await send("POST", "/boards/GAME/issues", {
    type: "bug",
    title: "Camera",
    description: "The lantern flickers",
  });
  await send("POST", "/boards/GAME/issues", { type: "task", title: "Mentions ash-1" });
  const keys = async (qs: string) => {
    const res = await send("GET", `/search/issues?${qs}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { issues: { key: string }[] }).issues.map((i) => i.key);
  };
  return { send, keys };
}

describe("search over HTTP", () => {
  it("GET /search/issues finds text across boards, best match first, with filters", async () => {
    const { keys } = await setup();
    expect(await keys("q=lantern")).toEqual(["ASH-1", "GAME-1"]);
    expect(await keys("q=lantern&board=GAME")).toEqual(["GAME-1"]);
    expect(await keys("q=lantern&board=ASH&board=GAME")).toEqual(["ASH-1", "GAME-1"]);
    expect(await keys("q=lantern&type=bug")).toEqual(["GAME-1"]);
    expect(await keys("q=ASH-1")).toEqual(["ASH-1", "GAME-2"]);
  });

  it("pages with a cursor and refuses a missing q or unknown board", async () => {
    const { send } = await setup();
    const first = await send("GET", "/search/issues?q=lantern&limit=1&detail=full");
    const page = (await first.json()) as { issues: object[]; nextCursor: string };
    expect(page.issues[0]).toHaveProperty("description");
    const next = await send("GET", `/search/issues?q=lantern&limit=1&cursor=${page.nextCursor}`);
    expect(await next.json()).toMatchObject({ issues: [{ key: "GAME-1" }], nextCursor: null });
    const missing = await send("GET", "/search/issues");
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "validation_failed" });
    const unknown = await send("GET", "/search/issues?q=x&board=NOPE");
    expect(unknown.status).toBe(404);
  });
});
