import { BadTokenLimiter, createTestDatabase, createToken, DEFAULT_PERSON } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp, openApiDocument, PUBLIC_ROUTES } from "./index.ts";

function setup(limiter = new BadTokenLimiter()) {
  const db = createTestDatabase();
  const app = createApp({ db, limiter });
  const make = (input: Parameters<typeof createToken>[2]) =>
    createToken(db, DEFAULT_PERSON, input).secret;
  const send = (
    secret: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    run?: number,
  ) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (secret) headers.authorization = `Bearer ${secret}`;
    if (run !== undefined) headers["ashlog-run"] = String(run);
    return app.request(path, {
      method,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
    });
  };
  return { send, make };
}

describe("auth on every route", () => {
  it("every route in openapi.json except the public ones answers 401 without a token", async () => {
    const { send } = setup();
    const paths = openApiDocument().paths ?? {};
    const checked: string[] = [];
    for (const [path, item] of Object.entries(paths)) {
      for (const method of Object.keys(item ?? {})) {
        const route = `${method.toUpperCase()} ${path}`;
        const isPublic = (PUBLIC_ROUTES as readonly string[]).includes(route);
        // openapi.json says the same: only public routes drop the bearer requirement.
        expect((item as Record<string, { security?: unknown[] }>)[method]?.security, route).toEqual(
          isPublic ? [] : undefined,
        );
        if (isPublic) continue;
        const res = await send(undefined, method.toUpperCase(), path.replace(/\{\w+\}/g, "x"));
        expect(res.status, route).toBe(401);
        checked.push(route);
      }
    }
    expect(checked.length).toBeGreaterThan(20);
    expect((await send(undefined, "GET", "/openapi.json")).status).toBe(401);
    expect((await send(undefined, "GET", "/no-such-route")).status).toBe(401);
    expect((await send(undefined, "GET", "/health")).status).toBe(200);
  });

  it("refuses a read-only token on writes but lets it read", async () => {
    const { send, make } = setup();
    const ro = make({ kind: "person", name: "phone", readOnly: true });
    expect((await send(ro, "GET", "/boards")).status).toBe(200);
    const res = await send(ro, "POST", "/boards", { key: "ASH", name: "Ashlog" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "token_read_only" });
  });

  it("a revoked token fails on the next request", async () => {
    const { send, make } = setup();
    const me = make({ kind: "person", name: "me" });
    const other = (await (
      await send(me, "POST", "/tokens", { kind: "person", name: "o" })
    ).json()) as {
      id: number;
      secret: string;
    };
    expect((await send(other.secret, "GET", "/boards")).status).toBe(200);
    expect((await send(me, "POST", `/tokens/${other.id}/revoke`)).status).toBe(204);
    expect((await send(other.secret, "GET", "/boards")).status).toBe(401);
  });

  it("an agent token's changes show the agent in activity, and it cannot manage tokens", async () => {
    const { send, make } = setup();
    const agent = make({ kind: "agent", name: "n", agent: "night-loop-2" });
    const start = { harness: "Claude Code", host: "cloud", sessionLink: "https://x/1" };
    const run = ((await (await send(agent, "POST", "/runs", start)).json()) as { id: number }).id;
    const board = { key: "ASH", name: "Ashlog" };
    const person = make({ kind: "person", name: "me" });
    expect((await send(agent, "POST", "/boards", board, run)).status).toBe(403);
    expect((await send(person, "POST", "/boards", board)).status).toBe(201);
    await send(person, "POST", "/boards/ASH/issues", { type: "task", title: "x" });
    const comment = { body: "Seen while working elsewhere." };
    expect((await send(agent, "POST", "/issues/ASH-1/comments", comment, run)).status).toBe(201);
    const page = (await (
      await send(agent, "GET", "/boards/ASH/activity", undefined, run)
    ).json()) as {
      activity: { actor: unknown }[];
    };
    expect(page.activity[0]?.actor).toEqual({ kind: "agent", id: "night-loop-2", runId: run });
    const res = await send(agent, "GET", "/tokens", undefined, run);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "person_only" });
  });

  it("rate-limits repeated bad tokens and setup codes, while a valid token still works", async () => {
    const { send, make } = setup(new BadTokenLimiter(2, 60_000));
    const good = make({ kind: "person", name: "me" });
    expect((await send("ashlog_bad1", "GET", "/boards")).status).toBe(401);
    expect((await send(undefined, "POST", "/setup/token", { code: "guess" })).status).toBe(401);
    const limited = await send("ashlog_bad2", "GET", "/boards");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: "rate_limited" });
    expect((await send(undefined, "POST", "/setup/token", { code: "guess" })).status).toBe(429);
    expect((await send(good, "GET", "/boards")).status).toBe(200);
  });
});
