import { createTestDatabase, createToken, DEFAULT_PERSON, firstColumnId } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };
const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://claude.ai/s/1" };
const PR = "https://github.com/acme/app/pull/7";

async function setup() {
  const db = createTestDatabase();
  const app = testApp(db);
  const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "night-loop" });
  const asAgent = { ...H, authorization: `Bearer ${agent.secret}` };
  const person = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: H,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  await person("POST", "/boards", { key: "ASH", name: "Ashlog" });
  await person("POST", "/boards/ASH/issues", {
    type: "task",
    title: "Build it",
    columnId: firstColumnId(db, "ASH", "todo"),
  });
  await person("PATCH", "/issues/ASH-1", { readiness: "ready_for_agent" });
  const call = (run: number, path: string, body?: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { ...asAgent, "ashlog-run": String(run) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const claimedRun = async () => {
    const res = await app.request("/runs", {
      method: "POST",
      headers: asAgent,
      body: JSON.stringify(start),
    });
    const run = ((await res.json()) as { id: number }).id;
    await call(run, "/runs/claim-next", { boards: ["ASH"] });
    return run;
  };
  return { person, call, claimedRun };
}

describe("hand back over HTTP", () => {
  it("POST /runs/hand-back done moves the issue to In review with its pull requests", async () => {
    const { person, call, claimedRun } = await setup();
    const res = await call(await claimedRun(), "/runs/hand-back", {
      outcome: "done",
      summary: "Built it.",
      pullRequests: [PR],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      outcome: "done",
      issue: { key: "ASH-1", statusCategory: "in_review", claim: null, pullRequests: [PR] },
      comment: { body: "Built it.", sessionLink: start.sessionLink },
    });
    const issue = await (await person("GET", "/issues/ASH-1")).json();
    expect(issue).toMatchObject({ pullRequests: [PR] });
  });

  it("answers validation_failed, issue_not_claimed and agent_only", async () => {
    const { person, call, claimedRun } = await setup();
    const run = await claimedRun();
    const noPr = await call(run, "/runs/hand-back", { outcome: "done", summary: "x" });
    expect(noPr.status).toBe(400);
    expect(await noPr.json()).toMatchObject({ code: "validation_failed" });
    const badPr = await call(run, "/runs/hand-back", {
      outcome: "done",
      summary: "x",
      pullRequests: ["https://example.com/pull/1"],
    });
    expect(badPr.status).toBe(400);
    await call(run, "/runs/hand-back", { outcome: "gave_up", summary: "Stuck." });
    const again = await call(run, "/runs/hand-back", { outcome: "gave_up", summary: "x" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "issue_not_claimed" });
    const asPerson = await person("POST", "/runs/hand-back", { outcome: "gave_up", summary: "x" });
    expect(asPerson.status).toBe(403);
    expect(await asPerson.json()).toMatchObject({ code: "agent_only" });
  });

  it("POST /runs/end while holding a claim sends the issue back to Todo", async () => {
    const { person, call, claimedRun } = await setup();
    const res = await call(await claimedRun(), "/runs/end");
    expect(res.status).toBe(200);
    const issue = await (await person("GET", "/issues/ASH-1")).json();
    expect(issue).toMatchObject({ statusCategory: "todo", claim: null });
  });
});
