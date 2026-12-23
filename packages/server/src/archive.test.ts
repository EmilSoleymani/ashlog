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
  await send("POST", "/boards/ASH/issues", { type: "task", title: "One" });
  await send("POST", "/boards/ASH/issues", { type: "task", title: "Two" });
  return send;
}

const keysOf = async (res: Response) =>
  ((await res.json()) as { issues: { key: string }[] }).issues.map((i) => i.key);

describe("archive and restore over HTTP", () => {
  it("POST /issues/{ref}/archive hides the issue from the list; restore brings it back", async () => {
    const send = await setup();
    const archived = await send("POST", "/issues/ash-1/archive");
    expect(archived.status).toBe(200);
    expect(await archived.json()).toMatchObject({ key: "ASH-1", archivedAt: expect.any(String) });
    expect(await keysOf(await send("GET", "/boards/ASH/issues"))).toEqual(["ASH-2"]);
    expect(await keysOf(await send("GET", "/boards/ASH/issues?includeArchived=true"))).toEqual([
      "ASH-1",
      "ASH-2",
    ]);
    expect((await send("GET", "/issues/ASH-1")).status).toBe(200);

    const restored = await send("POST", "/issues/ASH-1/restore");
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ archivedAt: null });
    expect(await keysOf(await send("GET", "/boards/ASH/issues"))).toEqual(["ASH-1", "ASH-2"]);
    expect((await send("POST", "/issues/ASH-9/archive")).status).toBe(404);
  });

  it("POST /boards/{key}/archive hides the board and its issues; restore brings them back", async () => {
    const send = await setup();
    const archived = await send("POST", "/boards/ash/archive");
    expect(archived.status).toBe(200);
    expect(await archived.json()).toMatchObject({ key: "ASH", archivedAt: expect.any(String) });
    const list = async (q = "") =>
      ((await (await send("GET", `/boards${q}`)).json()) as { boards: { key: string }[] }).boards;
    expect(await list()).toEqual([]);
    expect((await list("?includeArchived=true")).map((b) => b.key)).toEqual(["ASH"]);
    expect(await keysOf(await send("GET", "/boards/ASH/issues"))).toEqual([]);
    expect((await send("GET", "/boards/ASH")).status).toBe(200);
    expect((await send("GET", "/issues/ASH-2")).status).toBe(200);

    const restored = await send("POST", "/boards/ASH/restore");
    expect(await restored.json()).toMatchObject({ archivedAt: null });
    expect((await list()).map((b) => b.key)).toEqual(["ASH"]);
    expect(await keysOf(await send("GET", "/boards/ASH/issues"))).toEqual(["ASH-1", "ASH-2"]);
    expect((await send("POST", "/boards/NOPE/restore")).status).toBe(404);
    expect((await send("GET", "/boards?includeArchived=maybe")).status).toBe(400);
  });

  it("has no route that deletes an issue, board, comment or activity", async () => {
    const send = await setup();
    const spec = (await (await send("GET", "/openapi.json")).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const deletes = Object.entries(spec.paths)
      .filter(([, ops]) => "delete" in ops)
      .map(([path]) => path);
    // Only a notification channel, a column, a watched repo, a GitHub connection or its webhooks, a label on an issue and a
    // blocked-by or pull request link can be removed, plus your own browser session (sign-out).
    expect(deletes.sort()).toEqual([
      "/boards/{key}/channels/{id}",
      "/boards/{key}/columns/{id}",
      "/boards/{key}/repos/{owner}/{name}",
      "/github/connections/{id}",
      "/github/connections/{id}/webhooks",
      "/issues/{ref}/blocked-by/{blocker}",
      "/issues/{ref}/labels/{label}",
      "/issues/{ref}/pull-requests/{owner}/{name}/{number}",
      "/session",
    ]);
  });
});
