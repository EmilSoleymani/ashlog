import { createTestDatabase, issueSetupCode } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { testApp } from "./test-app.ts";

function setup(withToken = true) {
  const db = createTestDatabase();
  const app = withToken ? testApp(db) : createApp({ db });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  return { db, send };
}

describe("tokens over HTTP", () => {
  it("POST makes a token whose secret only the create response shows; GET lists it", async () => {
    const { send } = setup();
    const res = await send("POST", "/tokens", { kind: "agent", name: "n", agent: "night-loop-2" });
    expect(res.status).toBe(201);
    const made = (await res.json()) as { id: number; secret: string };
    expect(made).toMatchObject({ kind: "agent", agent: "night-loop-2", warnings: [] });
    expect(made.secret).toMatch(/^ashlog_/);
    const list = await send("GET", "/tokens");
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(made.secret);
    expect(JSON.parse(text)).toMatchObject({
      tokens: [{ name: "tests" }, { id: made.id, name: "n" }],
    });
  });

  it("POST refuses an expiry over a year", async () => {
    const { send } = setup();
    const res = await send("POST", "/tokens", { kind: "person", name: "x", expiresInDays: 400 });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "validation_failed" });
  });

  it("POST /tokens/{id}/revoke revokes a token once", async () => {
    const { send } = setup();
    const made = (await (await send("POST", "/tokens", { kind: "person", name: "x" })).json()) as {
      id: number;
    };
    expect((await send("POST", `/tokens/${made.id}/revoke`)).status).toBe(204);
    expect((await send("POST", `/tokens/${made.id}/revoke`)).status).toBe(404);
    expect(await (await send("GET", "/tokens")).json()).toMatchObject({
      tokens: [{ name: "tests" }],
    });
  });

  it("POST /tokens/{id}/revoke refuses the last full person token with 409", async () => {
    const { send } = setup();
    const { tokens } = (await (await send("GET", "/tokens")).json()) as {
      tokens: { id: number; lastPersonToken: boolean }[];
    };
    expect(tokens).toMatchObject([{ lastPersonToken: true }]);
    const res = await send("POST", `/tokens/${tokens[0]?.id}/revoke`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "last_person_token",
      hint: "Make another person token first, then revoke this one.",
    });
  });

  it("POST /setup/token trades the setup code once, with no token", async () => {
    const { db, send } = setup(false);
    const code = issueSetupCode(db) as string;
    expect((await send("POST", "/setup/token", { code: "nope" })).status).toBe(401);
    const res = await send("POST", "/setup/token", { code, name: "Mac" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      kind: "person",
      name: "Mac",
      secret: expect.any(String),
    });
    const again = await send("POST", "/setup/token", { code });
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ code: "unauthorized" });
  });
});
