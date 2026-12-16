import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

describe("the Board view over HTTP", () => {
  it("GET /boards/{key}/board-view answers rows by epic with cards and counts", async () => {
    const app = testApp();
    const send = (method: string, path: string, body?: unknown) =>
      app.request(
        path,
        body === undefined
          ? { method }
          : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
    await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
    const add = async (body: object) =>
      ((await (await send("POST", "/boards/ASH/issues", body)).json()) as { key: string }).key;
    const loose = await add({ type: "bug", title: "Loose" });
    const epic = await add({ type: "epic", title: "Epic" });
    const story = await add({ type: "story", title: "Story", parent: epic });
    await add({ type: "task", title: "Sub", parent: story });
    await send("POST", `/issues/${story}/blocked-by`, { blocker: loose });

    const res = await send("GET", "/boards/ASH/board-view");
    expect(res.status).toBe(200);
    const view = (await res.json()) as {
      columns: { name: string; count: number }[];
      rows: { epic: { key: string; blocked: number } | null; cards: unknown[] }[];
    };
    expect(view.rows.map((r) => r.epic?.key ?? null)).toEqual([epic, null]);
    expect(view.rows[0]?.epic?.blocked).toBe(1);
    expect(view.rows[0]?.cards).toEqual([
      expect.objectContaining({
        key: story,
        blockedBy: [loose],
        subIssues: { done: 0, total: 1 },
        claimStale: false,
      }),
    ]);
    expect(view.columns.reduce((sum, c) => sum + c.count, 0)).toBe(2);

    expect((await send("GET", "/boards/NOPE/board-view")).status).toBe(404);
  });
});
