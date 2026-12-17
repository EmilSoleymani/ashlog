import { createTestDatabase, createToken, DEFAULT_PERSON, firstColumnId } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };
const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://claude.ai/s/1" };

async function setup(count: number) {
  const db = createTestDatabase();
  const app = testApp(db);
  const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "night-loop" });
  const asAgent = { ...H, authorization: `Bearer ${agent.secret}` };
  const person = (method: string, path: string, body: unknown) =>
    app.request(path, { method, headers: H, body: JSON.stringify(body) });
  await person("POST", "/boards", { key: "ASH", name: "Ashlog" });
  const columnId = firstColumnId(db, "ASH", "todo");
  for (let i = 1; i <= count; i++) {
    await person("POST", "/boards/ASH/issues", { type: "task", title: `Issue ${i}`, columnId });
    await person("PATCH", `/issues/ASH-${i}`, { readiness: "ready_for_agent" });
  }
  const startRun = async () =>
    (
      (await (
        await app.request("/runs", {
          method: "POST",
          headers: asAgent,
          body: JSON.stringify(start),
        })
      ).json()) as { id: number }
    ).id;
  const claimNext = (run: number, body: unknown = { boards: ["ASH"] }) =>
    app.request("/runs/claim-next", {
      method: "POST",
      headers: { ...asAgent, "ashlog-run": String(run) },
      body: JSON.stringify(body),
    });
  return { app, person, startRun, claimNext };
}

describe("claim next over HTTP", () => {
  it("POST /runs/claim-next claims the top issue with its new comments", async () => {
    const { person, startRun, claimNext } = await setup(2);
    await person("POST", "/issues/ASH-1/comments", { body: "mind the migration" });
    const res = await claimNext(await startRun());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      code: "claimed",
      issue: { key: "ASH-1", statusCategory: "in_progress", claim: { kind: "agent" } },
      comments: [{ body: "mind the migration", new: true }],
    });
  });

  it("answers nothing_pickable, run_holds_claim, not_found and validation_failed", async () => {
    const { startRun, claimNext } = await setup(1);
    const run = await startRun();
    await claimNext(run);
    const again = await claimNext(run);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "run_holds_claim" });
    const empty = await claimNext(await startRun(), { boards: ["ASH"], modelTiers: ["light"] });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ code: "nothing_pickable", issue: null });
    expect((await claimNext(run, { boards: ["NOPE"] })).status).toBe(404);
    expect((await claimNext(run, { boards: "ASH" })).status).toBe(400);
  });

  it("refuses person tokens with agent_only", async () => {
    const { person } = await setup(1);
    const res = await person("POST", "/runs/claim-next", { boards: ["ASH"] });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "agent_only" });
  });

  it("concurrent calls never claim an issue twice", async () => {
    const { startRun, claimNext } = await setup(3);
    const runs = await Promise.all(Array.from({ length: 10 }, startRun));
    const results = await Promise.all(
      [...runs, ...runs].map(
        async (run) => (await (await claimNext(run)).json()) as { issue: { key: string } | null },
      ),
    );
    const keys = results.flatMap((r) => (r.issue ? [r.issue.key] : []));
    expect(keys.sort()).toEqual(["ASH-1", "ASH-2", "ASH-3"]);
  });
});
