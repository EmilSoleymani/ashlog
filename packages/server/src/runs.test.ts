import { createTestDatabase, createToken, DEFAULT_PERSON, sweepRuns } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://claude.ai/s/1" };

function setup() {
  const db = createTestDatabase();
  const app = testApp(db);
  const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "night-loop" });
  const send = (
    method: string,
    path: string,
    opts: { body?: unknown; run?: number | string | undefined } = {},
  ) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${agent.secret}`,
    };
    if (opts.run !== undefined) headers["ashlog-run"] = String(opts.run);
    const body = opts.body === undefined ? null : JSON.stringify(opts.body);
    return app.request(path, { method, headers, body });
  };
  const startRun = async () =>
    (await (await send("POST", "/runs", { body: start })).json()) as {
      id: number;
      lastHeartbeatAt: string;
    };
  return { db, app, send, startRun };
}

describe("runs over HTTP", () => {
  it("POST /runs starts a run of the agent with a server-made id", async () => {
    const { send } = setup();
    const res = await send("POST", "/runs", { body: { ...start, model: "sonnet" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      id: 1,
      agent: "night-loop",
      model: "sonnet",
      endedAt: null,
    });
    const chosen = await send("POST", "/runs", { body: { ...start, id: 42 } });
    expect(chosen.status).toBe(400);
  });

  it("refuses POST /runs for a person token", async () => {
    const { app } = setup();
    const res = await app.request("/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(start),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "agent_only" });
  });

  it("an agent call without a live run fails with a hint to call start_run", async () => {
    const { send, startRun } = setup();
    for (const run of [undefined, 99, "nope"]) {
      const res = await send("GET", "/boards", { run });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string; hint: string };
      expect(body.code).toBe("run_required");
      expect(body.hint).toContain("start_run");
    }
    const { id } = await startRun();
    expect((await send("GET", "/boards", { run: id })).status).toBe(200);
    expect((await send("GET", `/boards?run_id=${id}`)).status).toBe(200);
  });

  it("heartbeat moves the run's last heartbeat; end ends it", async () => {
    const { send, startRun } = setup();
    const run = await startRun();
    await new Promise((r) => setTimeout(r, 5));
    const beat = await send("POST", "/runs/heartbeat", { run: run.id });
    expect(beat.status).toBe(200);
    const beaten = (await beat.json()) as { lastHeartbeatAt: string };
    expect(beaten.lastHeartbeatAt > run.lastHeartbeatAt).toBe(true);
    const end = await send("POST", "/runs/end", { run: run.id });
    expect(end.status).toBe(200);
    expect(await end.json()).toMatchObject({ id: run.id, endedAt: expect.any(String) });
    const after = await send("POST", "/runs/heartbeat", { run: run.id });
    expect(after.status).toBe(403);
    expect(await after.json()).toMatchObject({ code: "run_required" });
  });

  it("a stale run shows staleAt until its next call; a dead run is ended", async () => {
    const { db, send, startRun } = setup();
    const run = await startRun();
    const later = (minutes: number) => new Date(Date.parse(run.lastHeartbeatAt) + minutes * 60_000);
    expect(sweepRuns(db, later(60)).stale).toEqual([run.id]);
    const beat = await send("POST", "/runs/heartbeat", { run: run.id });
    expect(await beat.json()).toMatchObject({ staleAt: null, endReason: null });
    expect(sweepRuns(db, later(24 * 60)).dead).toEqual([run.id]);
    const after = await send("POST", "/runs/heartbeat", { run: run.id });
    expect(after.status).toBe(403);
    expect(await after.json()).toMatchObject({ code: "run_required" });
  });

  it("a person token needs no run anywhere", async () => {
    const { app } = setup();
    expect((await app.request("/boards")).status).toBe(200);
    const res = await app.request("/runs/heartbeat", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "agent_only" });
  });

  it("an agent's comment shows its run's session link", async () => {
    const { app, send, startRun } = setup();
    await app.request("/boards", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ASH", name: "Ashlog" }),
    });
    await app.request("/boards/ASH/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "task", title: "One" }),
    });
    const { id } = await startRun();
    const res = await send("POST", "/issues/ASH-1/comments", { body: { body: "on it" }, run: id });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      actor: { kind: "agent", id: "night-loop", runId: id },
      sessionLink: start.sessionLink,
    });
  });
});
