import { createTestDatabase, createToken, DEFAULT_PERSON } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };
const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://claude.ai/s/1" };
const Q = {
  question: "Which database?",
  options: [
    { label: "SQLite", consequence: "One file, no server." },
    { label: "Postgres", consequence: "Needs a server." },
  ],
  recommended: "SQLite",
  reason: "Self-hosters want one file.",
  context: "See ADR 0011.",
};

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
  await person("POST", "/boards/ASH/issues", { type: "task", title: "Build it" });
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

describe("questions over HTTP", () => {
  it("POST /issues/{ref}/questions asks as a person and sets Needs info", async () => {
    const { person } = await setup();
    const res = await person("POST", "/issues/ASH-1/questions", Q);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      question: { question: "Which database?", recommended: "SQLite", state: "open" },
      issue: { key: "ASH-1", readiness: "needs_info" },
    });
    const issue = await (await person("GET", "/issues/ASH-1")).json();
    expect(issue).toMatchObject({ questions: [{ question: "Which database?", state: "open" }] });
    const patch = await person("PATCH", "/issues/ASH-1", { readiness: "ready_for_agent" });
    expect(patch.status).toBe(409);
    expect(await patch.json()).toMatchObject({ code: "questions_open" });
  });

  it("answers validation_failed for a bad question and person_only for an agent", async () => {
    const { person, call, claimedRun } = await setup();
    const bad = await person("POST", "/issues/ASH-1/questions", { ...Q, recommended: "MySQL" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
    const asAgent = await call(await claimedRun(), "/issues/ASH-1/questions", Q);
    expect(asAgent.status).toBe(403);
    expect(await asAgent.json()).toMatchObject({ code: "person_only" });
  });

  it("POST /runs/hand-back needs_person with questions ends the claim in Needs info", async () => {
    const { person, call, claimedRun } = await setup();
    const res = await call(await claimedRun(), "/runs/hand-back", {
      outcome: "needs_person",
      summary: "Need a decision.",
      questions: [Q],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      issue: {
        readiness: "needs_info",
        claim: null,
        questions: [{ state: "open", sessionLink: start.sessionLink }],
      },
    });
    const activity = (await (await person("GET", "/issues/ASH-1/activity")).json()) as {
      activity: { action: string }[];
    };
    const actions = activity.activity.map((a) => a.action);
    expect(actions.slice(0, 2)).toEqual(["issue.handed_back", "question.asked"]);
  });
});
