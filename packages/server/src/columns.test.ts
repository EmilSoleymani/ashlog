import { createTestDatabase } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

interface Column {
  id: number;
  name: string;
  category: string;
  position: number;
}

async function setup() {
  const app = createApp({ db: createTestDatabase() });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  const created = await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
  const { columns } = (await created.json()) as { columns: Column[] };
  const idOf = (name: string) => columns.find((c) => c.name === name)?.id;
  const names = async () => {
    const res = await send("GET", "/boards/ASH/columns");
    return ((await res.json()) as { columns: Column[] }).columns.map((c) => c.name);
  };
  return { send, idOf, names };
}

const DEFAULTS = ["Backlog", "Todo", "In progress", "In review", "Done", "Canceled"];

describe("board columns over HTTP", () => {
  it("returns a new board's six default columns on the board and on GET columns", async () => {
    const { send, names } = await setup();
    const board = (await (await send("GET", "/boards/ash")).json()) as { columns: Column[] };
    expect(board.columns.map((c) => [c.position, c.category])).toEqual([
      [0, "backlog"],
      [1, "todo"],
      [2, "in_progress"],
      [3, "in_review"],
      [4, "done"],
      [5, "canceled"],
    ]);
    expect(await names()).toEqual(DEFAULTS);
    expect((await send("GET", "/boards/NOPE/columns")).status).toBe(404);
  });

  it("POST adds a column, and refuses an unknown category", async () => {
    const { send, names } = await setup();
    const res = await send("POST", "/boards/ASH/columns", {
      name: "QA",
      category: "in_review",
      position: 4,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "QA", category: "in_review", position: 4 });
    expect((await names())[4]).toBe("QA");
    const bad = await send("POST", "/boards/ASH/columns", { name: "X", category: "blocked" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
  });

  it("PATCH renames and reorders a column", async () => {
    const { send, idOf, names } = await setup();
    const res = await send("PATCH", `/boards/ASH/columns/${idOf("Done")}`, {
      name: "Shipped",
      position: 0,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: "Shipped", category: "done", position: 0 });
    expect(await names()).toEqual(["Shipped", ...DEFAULTS.filter((n) => n !== "Done")]);
    expect((await send("PATCH", "/boards/ASH/columns/9999", { name: "x" })).status).toBe(404);
  });

  it("DELETE removes a column but keeps the last Todo", async () => {
    const { send, idOf, names } = await setup();
    const res = await send("DELETE", `/boards/ASH/columns/${idOf("Backlog")}`);
    expect(res.status).toBe(204);
    expect(await names()).toEqual(DEFAULTS.slice(1));
    const last = await send("DELETE", `/boards/ASH/columns/${idOf("Todo")}`);
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({
      code: "column_category_required",
      hint: expect.any(String),
    });
  });
});
