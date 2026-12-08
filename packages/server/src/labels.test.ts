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
  await send("POST", "/boards/ASH/issues", { type: "bug", title: "Crash" });
  await send("POST", "/boards/ASH/issues", { type: "task", title: "Polish" });
  return send;
}

describe("labels over HTTP", () => {
  it("POST creates a label and refuses a duplicate name; GET lists them", async () => {
    const send = await setup();
    const res = await send("POST", "/boards/ASH/labels", { name: "bug", color: "#D9480F" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "bug", color: "#d9480f", archivedAt: null });
    const dup = await send("POST", "/boards/ASH/labels", { name: "BUG" });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ code: "label_name_taken" });
    const list = await send("GET", "/boards/ash/labels");
    expect(((await list.json()) as { labels: { name: string }[] }).labels).toHaveLength(1);
    expect((await send("GET", "/boards/NOPE/labels")).status).toBe(404);
  });

  it("PATCH renames and archives a label, and archived labels cannot be attached", async () => {
    const send = await setup();
    const { id } = (await (await send("POST", "/boards/ASH/labels", { name: "old" })).json()) as {
      id: number;
    };
    const res = await send("PATCH", `/boards/ASH/labels/${id}`, { name: "legacy", archived: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: "legacy", archivedAt: expect.any(String) });
    const attach = await send("POST", "/issues/ASH-1/labels", { label: "legacy" });
    expect(attach.status).toBe(409);
    expect(await attach.json()).toMatchObject({ code: "label_archived" });
    expect((await send("PATCH", `/boards/GAME/labels/${id}`, { name: "x" })).status).toBe(404);
  });

  it("attaches, filters by and detaches labels on issues", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/labels", { name: "bug" });
    await send("POST", "/boards/ASH/labels", { name: "ui" });
    const res = await send("POST", "/issues/ASH-1/labels", { label: "bug" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ key: "ASH-1", labels: ["bug"], version: 2 });
    await send("POST", "/issues/ASH-1/labels", { label: "ui" });
    await send("POST", "/issues/ASH-2/labels", { label: "ui" });
    const keys = async (query: string) => {
      const page = await send("GET", `/boards/ASH/issues?${query}`);
      return ((await page.json()) as { issues: { key: string }[] }).issues.map((i) => i.key);
    };
    expect(await keys("label=ui")).toEqual(["ASH-1", "ASH-2"]);
    expect(await keys("label=ui&label=bug")).toEqual(["ASH-1"]);
    expect(await keys("label=bug&label=ui&labelMatch=any")).toEqual(["ASH-1", "ASH-2"]);
    expect((await send("GET", "/boards/ASH/issues?label=nope")).status).toBe(400);
    const off = await send("DELETE", "/issues/ASH-1/labels/BUG");
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ labels: ["ui"] });
    const activity = await send("GET", "/issues/ASH-1/activity");
    expect(
      ((await activity.json()) as { activity: { action: string }[] }).activity[0],
    ).toMatchObject({ action: "issue.unlabeled" });
  });

  it("lists the named colours, accepts a name or hex code, and defaults to a named colour", async () => {
    const send = await setup();
    const { colors } = (await (await send("GET", "/label-colors")).json()) as {
      colors: { name: string; hex: string }[];
    };
    expect(colors).toHaveLength(20);
    const teal = colors.find((c) => c.name === "teal")?.hex;
    const named = await send("POST", "/boards/ASH/labels", { name: "a", color: "Teal" });
    expect(await named.json()).toMatchObject({ color: teal });
    const plain = (await (await send("POST", "/boards/ASH/labels", { name: "b" })).json()) as {
      color: string;
    };
    expect(colors.map((c) => c.hex)).toContain(plain.color);
    const bad = await send("POST", "/boards/ASH/labels", { name: "c", color: "beige" });
    expect(bad.status).toBe(400);
  });

  it("refuses a label from another board", async () => {
    const send = await setup();
    const { id } = (await (await send("POST", "/boards/GAME/labels", { name: "art" })).json()) as {
      id: number;
    };
    const res = await send("POST", "/issues/ASH-1/labels", { label: id });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "label_other_board" });
  });
});
