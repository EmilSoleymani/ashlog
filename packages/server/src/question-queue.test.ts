import { createTestDatabase } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const H = { "content-type": "application/json" };
const Q = {
  question: "Which way?",
  options: [
    { label: "Left", consequence: "Go left." },
    { label: "Right", consequence: "Go right." },
  ],
  recommended: "Left",
  reason: "Shorter.",
};

async function setup() {
  const app = testApp(createTestDatabase());
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: H,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  await call("POST", "/boards", { key: "ASH", name: "Ashlog" });
  await call("POST", "/boards", { key: "OPS", name: "Ops" });
  for (const title of ["Pick a format", "Save files", "Load files"]) {
    await call("POST", "/boards/ASH/issues", { type: "task", title });
  }
  await call("POST", "/boards/OPS/issues", { type: "task", title: "Deploy" });
  return { call };
}

describe("question queue over HTTP", () => {
  it("GET /questions lists open questions, most waiting behind first, with the total", async () => {
    const { call } = await setup();
    await call("POST", "/issues/ASH-2/blocked-by", { blocker: "ASH-1" });
    await call("POST", "/issues/ASH-3/blocked-by", { blocker: "ASH-2" });
    await call("POST", "/issues/OPS-1/questions", Q);
    await call("POST", "/issues/ASH-1/questions", Q);
    const res = await call("GET", "/questions");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      questions: [
        { issue: { key: "ASH-1", readiness: "needs_info" }, waiting: 2, question: Q },
        { issue: { key: "OPS-1" }, waiting: 0 },
      ],
      total: 2,
      nextCursor: null,
    });
    const ops = await (await call("GET", "/questions?board=OPS")).json();
    expect(ops).toMatchObject({ total: 1, questions: [{ issue: { key: "OPS-1" } }] });
    const both = await (await call("GET", "/questions?board=OPS&board=ASH")).json();
    expect(both).toMatchObject({ total: 2 });
  });

  it("answers 404 for an unknown board and 400 for a bad cursor", async () => {
    const { call } = await setup();
    const unknown = await call("GET", "/questions?board=NOPE");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "not_found" });
    const bad = await call("GET", "/questions?cursor=nope");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "validation_failed" });
  });
});
