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
  await send("POST", "/boards/ASH/issues", { type: "story", title: "Story" });
  await send("POST", "/boards/ASH/issues", { type: "task", title: "Sub-issue" });
  await send("PUT", "/issues/ASH-2/parent", { parent: "ASH-1" });
  return send;
}

describe("model tiers over HTTP", () => {
  it("PATCH sets and clears an issue's tier; GET says where it comes from", async () => {
    const send = await setup();
    const set = await send("PATCH", "/issues/ASH-1", { modelTier: "frontier" });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ modelTier: "frontier", modelTierSource: "set" });
    expect(await (await send("GET", "/issues/ASH-2")).json()).toMatchObject({
      modelTier: "frontier",
      modelTierSource: "inherited",
    });
    await send("PATCH", "/issues/ASH-1", { modelTier: null });
    expect(await (await send("GET", "/issues/ASH-2")).json()).toMatchObject({
      modelTier: "standard",
      modelTierSource: "board_default",
    });
    const bad = await send("PATCH", "/issues/ASH-1", { modelTier: "opus" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
  });

  it("PATCH /boards sets the default tier, and the list filters by effective tier", async () => {
    const send = await setup();
    const board = await send("PATCH", "/boards/ASH", { defaultModelTier: "light" });
    expect(board.status).toBe(200);
    expect(await board.json()).toMatchObject({ defaultModelTier: "light" });
    await send("PATCH", "/issues/ASH-2", { modelTier: "frontier" });
    const list = async (tier: string) =>
      (
        (await (await send("GET", `/boards/ASH/issues?modelTier=${tier}`)).json()) as {
          issues: { key: string }[];
        }
      ).issues.map((i) => i.key);
    expect(await list("light")).toEqual(["ASH-1"]);
    expect(await list("frontier")).toEqual(["ASH-2"]);
    expect(await list("standard")).toEqual([]);
    expect((await send("GET", "/boards/ASH/issues?modelTier=huge")).status).toBe(400);
  });
});
