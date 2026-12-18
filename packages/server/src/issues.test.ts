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
      status: "Backlog",
      statusCategory: "backlog",
      version: 1,
    });
    const second = await send("POST", "/boards/ASH/issues", { type: "bug", title: "Crash" });
    expect(await second.json()).toMatchObject({ key: "ASH-2" });
  });

  it("POST creates in a chosen column of the board, and refuses another board's column", async () => {
    const send = await setup();
    const columns = (await (await send("GET", "/boards/ASH/columns")).json()) as {
      columns: { id: number; category: string }[];
    };
    const todo = columns.columns.find((c) => c.category === "todo");
    const res = await send("POST", "/boards/ASH/issues", {
      type: "task",
      title: "Now",
      columnId: todo?.id,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ columnId: todo?.id, status: "Todo" });
    const bad = await send("POST", "/boards/ASH/issues", {
      type: "task",
      title: "x",
      columnId: 999,
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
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
    const detail = { ...created, children: [], epicProgress: null, blockedBy: [], blocks: [] };
    expect(await (await send("GET", "/issues/ash-1")).json()).toEqual(detail);
    expect(await (await send("GET", `/issues/${created.id}`)).json()).toEqual(detail);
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

describe("listing and moving issues over HTTP", () => {
  it("GET lists concise issues, filters, and pages with a cursor", async () => {
    const send = await setup();
    for (const title of ["a", "b", "c"]) {
      await send("POST", "/boards/ASH/issues", { type: "task", title });
    }
    await send("PATCH", "/issues/ASH-3", { type: "bug" });
    const res = await send("GET", "/boards/ash/issues?limit=2");
    expect(res.status).toBe(200);
    const page = (await res.json()) as { issues: { key: string }[]; nextCursor: string };
    expect(page.issues).toEqual([
      expect.objectContaining({ key: "ASH-1", status: "Backlog", readiness: "needs_triage" }),
      expect.objectContaining({ key: "ASH-2" }),
    ]);
    expect(page.issues[0]).not.toHaveProperty("description");
    const next = await send("GET", `/boards/ASH/issues?limit=2&cursor=${page.nextCursor}`);
    expect(await next.json()).toMatchObject({ issues: [{ key: "ASH-3" }], nextCursor: null });
    const bugs = await send(
      "GET",
      "/boards/ASH/issues?type=bug&statusCategory=backlog&detail=full",
    );
    expect(await bugs.json()).toMatchObject({ issues: [{ key: "ASH-3", description: "" }] });
    const bad = await send("GET", "/boards/ASH/issues?statusCategory=later");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
  });

  it("POST /move sets the column and rank, and refuses a bad anchor", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "task", title: "a" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "b" });
    const top = await send("POST", "/issues/ASH-2/move", { position: { before: "ASH-1" } });
    expect(top.status).toBe(200);
    expect(await top.json()).toMatchObject({ key: "ASH-2", version: 2 });
    const order = (await (await send("GET", "/boards/ASH/issues")).json()) as {
      issues: { key: string }[];
    };
    expect(order.issues.map((i) => i.key)).toEqual(["ASH-2", "ASH-1"]);
    const { columns } = (await (await send("GET", "/boards/ASH/columns")).json()) as {
      columns: { id: number; name: string }[];
    };
    const done = columns.find((c) => c.name === "Done")?.id;
    const moved = await send("POST", "/issues/ASH-1/move", { columnId: done });
    expect(await moved.json()).toMatchObject({ status: "Done", statusCategory: "done" });
    const bad = await send("POST", "/issues/ASH-2/move", { position: { after: "ASH-2" } });
    expect(bad.status).toBe(400);
    const stale = await send("POST", "/issues/ASH-2/move", { position: "bottom", if_version: 1 });
    expect(stale.status).toBe(409);
  });

  it("PATCH changes fields, column, parent and labels in one call, or none of them", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "epic", title: "Epic" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "Task" });
    await send("POST", "/boards/ASH/labels", { name: "ui" });
    const board = (await (await send("GET", "/boards/ASH")).json()) as {
      columns: { id: number; category: string }[];
    };
    const doing = board.columns.find((c) => c.category === "in_progress")?.id;
    const ok = await send("PATCH", "/issues/ASH-2", {
      title: "Task, renamed",
      columnId: doing,
      parent: "ASH-1",
      addLabels: ["ui"],
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      title: "Task, renamed",
      statusCategory: "in_progress",
      parentKey: "ASH-1",
      labels: ["ui"],
    });
    const bad = await send("PATCH", "/issues/ASH-2", { title: "Lost", removeLabels: ["nope"] });
    expect(bad.status).toBe(404);
    expect(await (await send("GET", "/issues/ASH-2")).json()).toMatchObject({
      title: "Task, renamed",
    });
  });

  it("PATCH sets readiness, the list filters by it, and a closed issue gets 409 issue_closed", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "task", title: "a" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "b" });
    const ready = await send("PATCH", "/issues/ASH-2", { readiness: "ready_for_agent" });
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ readiness: "ready_for_agent", version: 2 });
    const list = await send("GET", "/boards/ASH/issues?readiness=ready_for_agent");
    expect(await list.json()).toMatchObject({ issues: [{ key: "ASH-2" }], nextCursor: null });
    const bad = await send("PATCH", "/issues/ASH-1", { readiness: "ready" });
    expect(bad.status).toBe(400);
    const { columns } = (await (await send("GET", "/boards/ASH/columns")).json()) as {
      columns: { id: number; name: string }[];
    };
    await send("POST", "/issues/ASH-1/move", {
      columnId: columns.find((c) => c.name === "Done")?.id,
    });
    const closed = await send("PATCH", "/issues/ASH-1", { readiness: "ready_for_human" });
    expect(closed.status).toBe(409);
    expect(await closed.json()).toMatchObject({ code: "issue_closed" });
    const activity = (await (await send("GET", "/issues/ASH-2/activity")).json()) as {
      activity: unknown[];
    };
    expect(activity.activity[0]).toMatchObject({
      action: "issue.updated",
      changes: { readiness: { from: "needs_triage", to: "ready_for_agent" } },
    });
  });
});

describe("parents and epic progress over HTTP", () => {
  it("PUT /parent sets and clears a parent; GET shows children and epic progress", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "epic", title: "E" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "S" });
    const set = await send("PUT", "/issues/ASH-2/parent", { parent: "ash-1", if_version: 1 });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ key: "ASH-2", parentKey: "ASH-1", version: 2 });
    expect(await (await send("GET", "/issues/ASH-1")).json()).toMatchObject({
      children: [{ key: "ASH-2", title: "S", status: "Backlog" }],
      epicProgress: {
        total: 1,
        done: 0,
        canceled: 0,
        byCategory: { backlog: 1, todo: 0, in_progress: 0, in_review: 0, done: 0 },
      },
    });
    const cleared = await send("PUT", "/issues/ASH-2/parent", { parent: null });
    expect(await cleared.json()).toMatchObject({ parentKey: null, version: 3 });
  });

  it("PUT /parent refuses an epic, a cycle and a stale version with 409", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "epic", title: "E" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "S" });
    await send("POST", "/boards/ASH/issues", { type: "task", title: "T" });
    const epic = await send("PUT", "/issues/ASH-1/parent", { parent: "ASH-2" });
    expect(epic.status).toBe(409);
    expect(await epic.json()).toMatchObject({ code: "hierarchy_invalid" });
    await send("PUT", "/issues/ASH-3/parent", { parent: "ASH-2" });
    const cycle = await send("PUT", "/issues/ASH-2/parent", { parent: "ASH-3" });
    expect(cycle.status).toBe(409);
    expect(await cycle.json()).toMatchObject({ code: "parent_cycle" });
    const stale = await send("PUT", "/issues/ASH-3/parent", { parent: null, if_version: 1 });
    expect(await stale.json()).toMatchObject({ code: "conflict", current: { key: "ASH-3" } });
    const bad = await send("PUT", "/issues/ASH-3/parent", { parent: true });
    expect(bad.status).toBe(400);
  });
});

describe("blocked-by links over HTTP", () => {
  it("POST adds a link across boards; GET shows both sides; the list filters on blocked", async () => {
    const send = await setup();
    await send("POST", "/boards", { key: "GAME", name: "Game" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "A" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "B" });
    await send("POST", "/boards/GAME/issues", { type: "task", title: "G" });
    const add = await send("POST", "/issues/ASH-1/blocked-by", { blocker: "game-1" });
    expect(add.status).toBe(200);
    expect(await add.json()).toMatchObject({ key: "ASH-1", blocked: true, version: 1 });
    expect(await (await send("GET", "/issues/ASH-1")).json()).toMatchObject({
      blocked: true,
      blockedBy: [{ key: "GAME-1", open: true }],
      blocks: [],
    });
    expect(await (await send("GET", "/issues/GAME-1")).json()).toMatchObject({
      blocked: false,
      blocks: [{ key: "ASH-1", open: true }],
    });
    const keys = async (q: string) =>
      (
        (await (await send("GET", `/boards/ASH/issues?${q}`)).json()) as {
          issues: { key: string }[];
        }
      ).issues.map((i) => i.key);
    expect(await keys("blocked=true")).toEqual(["ASH-1"]);
    expect(await keys("blocked=false")).toEqual(["ASH-2"]);
  });

  it("POST refuses a cycle with 409; DELETE removes a link, then 404s", async () => {
    const send = await setup();
    await send("POST", "/boards/ASH/issues", { type: "story", title: "A" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "B" });
    await send("POST", "/issues/ASH-1/blocked-by", { blocker: "ASH-2" });
    const cycle = await send("POST", "/issues/ASH-2/blocked-by", { blocker: "ASH-1" });
    expect(cycle.status).toBe(409);
    expect(await cycle.json()).toMatchObject({ code: "link_cycle" });
    const removed = await send("DELETE", "/issues/ASH-1/blocked-by/ash-2");
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ blocked: false });
    const again = await send("DELETE", "/issues/ASH-1/blocked-by/ASH-2");
    expect(again.status).toBe(404);
  });

  it("PUT /issues/{ref}/board moves an issue and its children; old keys still find them", async () => {
    const send = await setup();
    await send("POST", "/boards", { key: "GAME", name: "Game" });
    await send("POST", "/boards/ASH/issues", { type: "epic", title: "E" });
    await send("POST", "/boards/ASH/issues", { type: "story", title: "S" });
    await send("PUT", "/issues/ASH-2/parent", { parent: "ASH-1" });
    const child = await send("PUT", "/issues/ASH-2/board", { board: "GAME" });
    expect(child.status).toBe(409);
    expect(await child.json()).toMatchObject({ code: "hierarchy_invalid" });
    const res = await send("PUT", "/issues/ASH-1/board", { board: "GAME", if_version: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ key: "GAME-1", boardKey: "GAME", version: 2 });
    expect(await (await send("GET", "/issues/ash-2")).json()).toMatchObject({
      key: "GAME-2",
      parentKey: "GAME-1",
    });
    const missing = await send("PUT", "/issues/GAME-1/board", { board: "NOPE" });
    expect(missing.status).toBe(404);
  });
});
