import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

async function setup() {
  const app = testApp();
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
  const add = async (body: object) => {
    const res = await send("POST", "/boards/ASH/issues", body);
    return ((await res.json()) as { key: string }).key;
  };
  return { send, add };
}

describe("issue rows over HTTP", () => {
  it("GET /boards/{key}/issue-rows groups by epic with blocked, blockers and claim", async () => {
    const { send, add } = await setup();
    const loose = await add({ type: "bug", title: "Loose" });
    const epic = await add({ type: "epic", title: "Epic" });
    const story = await add({ type: "story", title: "Story", parent: epic });
    const sub = await add({ type: "task", title: "Sub", parent: story });
    await send("POST", `/issues/${sub}/blocked-by`, { blocker: loose });
    await send("POST", `/issues/${story}/claim`);

    const res = await send("GET", "/boards/ASH/issue-rows");
    expect(res.status).toBe(200);
    const page = (await res.json()) as {
      rows: { key: string; blocked: boolean; blockedBy: string[]; claim: unknown }[];
      nextCursor: string | null;
    };
    expect(page.rows.map((r) => r.key)).toEqual([epic, story, sub, loose]);
    expect(page.rows[2]).toMatchObject({
      parentKey: story,
      blocked: true,
      blockedBy: [loose],
      epic: { key: epic, title: "Epic" },
    });
    const detail = (await (await send("GET", `/issues/${story}`)).json()) as { claim: unknown };
    expect(page.rows[1]?.claim).toEqual(detail.claim);
    expect(page.nextCursor).toBeNull();
  });

  it("narrows with q and pages with a cursor", async () => {
    const { send, add } = await setup();
    await add({ type: "task", title: "Lantern shader" });
    await add({ type: "task", title: "Camera" });
    await add({ type: "task", title: "Lantern fog" });
    const keys = async (qs: string) =>
      (
        (await (await send("GET", `/boards/ASH/issue-rows?${qs}`)).json()) as {
          rows: { key: string }[];
        }
      ).rows.map((r) => r.key);
    expect(await keys("q=lantern")).toEqual(["ASH-1", "ASH-3"]);
    expect(await keys("q=ash-2")).toEqual(["ASH-2"]);

    const first = (await (await send("GET", "/boards/ASH/issue-rows?limit=2")).json()) as {
      nextCursor: string;
    };
    expect(await keys(`limit=2&cursor=${first.nextCursor}`)).toEqual(["ASH-3"]);
  });

  it("answers 400 for a bad cursor and 404 for an unknown board", async () => {
    const { send } = await setup();
    expect((await send("GET", "/boards/ASH/issue-rows?cursor=nope")).status).toBe(400);
    expect((await send("GET", "/boards/NOPE/issue-rows")).status).toBe(404);
  });
});
