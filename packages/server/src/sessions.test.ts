import {
  BadTokenLimiter,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  issueSetupCode,
} from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

const ORIGIN = "http://127.0.0.1:3000";
const HOST = "127.0.0.1:3000";

function setup(options: { trustProxy?: boolean; limiter?: BadTokenLimiter } = {}) {
  const db = createTestDatabase();
  const app = createApp({ db, ...options });
  const token = (input: Parameters<typeof createToken>[2]) =>
    createToken(db, DEFAULT_PERSON, input);
  /** Sends like a browser on the UI's own page: Host and Origin are this server's. */
  const send = (
    method: string,
    path: string,
    {
      body,
      cookie,
      headers = {},
    }: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
  ) => {
    const h: Record<string, string> = {
      "content-type": "application/json",
      host: HOST,
      ...headers,
    };
    if (cookie) h.cookie = cookie;
    if (method !== "GET" && !("origin" in headers)) h.origin = ORIGIN;
    return app.request(`${ORIGIN}${path}`, {
      method,
      headers: Object.fromEntries(Object.entries(h).filter(([, v]) => v !== "")),
      body: body === undefined ? null : JSON.stringify(body),
    });
  };
  const signIn = async (body: unknown) => {
    const res = await send("POST", "/session", { body });
    const setCookie = res.headers.get("set-cookie") ?? "";
    return { res, setCookie, cookie: setCookie.split(";")[0] ?? "" };
  };
  return { db, send, token, signIn };
}

describe("browser sign-in", () => {
  it("signs in with a person token and sets an HttpOnly SameSite=Strict cookie", async () => {
    const { send, token, signIn } = setup();
    const made = token({ kind: "person", name: "me" });
    const { res, setCookie, cookie } = await signIn({ token: made.secret });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      person: DEFAULT_PERSON.id,
      readOnly: false,
      tokenId: made.id,
      tokenName: "me",
    });
    // The cookie's secret is never in the body, so page script cannot read it.
    expect(JSON.stringify(body)).not.toContain(cookie.split("=")[1]);
    expect(setCookie).toMatch(/^ashlog_session=[\w-]{43};/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Secure");

    expect((await send("GET", "/boards", { cookie })).status).toBe(200);
    const me = await send("GET", "/session", { cookie });
    expect(await me.json()).toMatchObject({ person: DEFAULT_PERSON.id, tokenName: "me" });
    const created = await send("POST", "/boards", { cookie, body: { key: "ASH", name: "Ashlog" } });
    expect(created.status).toBe(201);
    const activity = (await (await send("GET", "/boards/ASH/activity", { cookie })).json()) as {
      activity: { actor: unknown }[];
    };
    expect(activity.activity[0]?.actor).toEqual(DEFAULT_PERSON);
  });

  it("signs in with the setup code once", async () => {
    const { db, send, signIn } = setup();
    const code = issueSetupCode(db) as string;
    const first = await signIn({ code });
    expect(first.res.status).toBe(201);
    expect(await first.res.json()).toMatchObject({ tokenName: "Web sign-in" });
    expect((await send("GET", "/tokens", { cookie: first.cookie })).status).toBe(200);
    expect((await signIn({ code })).res.status).toBe(401);
  });

  it("refuses an agent token with a clear message", async () => {
    const { token, signIn } = setup();
    const agent = token({ kind: "agent", name: "a", agent: "night-loop-2" }).secret;
    const { res, setCookie } = await signIn({ token: agent });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "person_only",
      message: "An agent token cannot sign in to the web UI.",
    });
    expect(setCookie).toBe("");
  });

  it("refuses a sign-in from a foreign Origin, and rate-limits bad attempts", async () => {
    const { send, token, signIn } = setup({ limiter: new BadTokenLimiter(2, 60_000) });
    const good = token({ kind: "person", name: "me" }).secret;
    const foreign = await send("POST", "/session", {
      body: { token: good },
      headers: { origin: "https://evil.test" },
    });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ code: "origin_not_allowed" });
    // No Origin at all (curl, scripts) may sign in.
    expect(
      (await send("POST", "/session", { body: { token: good }, headers: { origin: "" } })).status,
    ).toBe(201);
    expect((await signIn({ token: "ashlog_bad" })).res.status).toBe(401);
    expect((await signIn({ code: "guess" })).res.status).toBe(401);
    expect((await signIn({ token: good })).res.status).toBe(429);
  });

  it("refuses cookie writes from a foreign or missing Origin, but not reads", async () => {
    const { send, token, signIn } = setup();
    const { cookie } = await signIn({ token: token({ kind: "person", name: "me" }).secret });
    const board = { key: "ASH", name: "Ashlog" };
    for (const origin of ["https://evil.test", ""]) {
      const res = await send("POST", "/boards", { cookie, body: board, headers: { origin } });
      expect(res.status, origin).toBe(403);
      expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
    }
    const read = await send("GET", "/boards", { cookie, headers: { origin: "https://evil.test" } });
    expect(read.status).toBe(200);
  });

  it("keeps a read-only token read-only through the cookie", async () => {
    const { send, token, signIn } = setup();
    const ro = token({ kind: "person", name: "phone", readOnly: true }).secret;
    const { cookie, res } = await signIn({ token: ro });
    expect(await res.json()).toMatchObject({ readOnly: true });
    expect((await send("GET", "/boards", { cookie })).status).toBe(200);
    const write = await send("POST", "/boards", { cookie, body: { key: "ASH", name: "A" } });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ code: "token_read_only" });
  });

  it("revoking the token ends the session: 401 and the cookie is cleared", async () => {
    const { send, token, signIn } = setup();
    const t = token({ kind: "person", name: "me" });
    token({ kind: "person", name: "spare" });
    const { cookie } = await signIn({ token: t.secret });
    expect((await send("POST", `/tokens/${t.id}/revoke`, { cookie })).status).toBe(204);
    const res = await send("GET", "/boards", { cookie });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toMatch(/^ashlog_session=;.*Max-Age=0/);
  });

  it("signs out: the cookie is cleared and stops working", async () => {
    const { send, token, signIn } = setup();
    const { cookie } = await signIn({ token: token({ kind: "person", name: "me" }).secret });
    const out = await send("DELETE", "/session", { cookie });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toMatch(/^ashlog_session=;.*Max-Age=0/);
    expect((await send("GET", "/boards", { cookie })).status).toBe(401);
  });

  it("GET /session with an API token has no session to show", async () => {
    const { send, token } = setup();
    const secret = token({ kind: "person", name: "me" }).secret;
    const res = await send("GET", "/session", { headers: { authorization: `Bearer ${secret}` } });
    expect(res.status).toBe(404);
  });

  it("does not take the cookie on /mcp", async () => {
    const { send, token, signIn } = setup();
    const { cookie } = await signIn({ token: token({ kind: "person", name: "me" }).secret });
    const res = await send("POST", "/mcp", {
      cookie,
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(res.status).toBe(401);
  });

  it("over TLS behind a trusted proxy the cookie is Secure and __Host- prefixed", async () => {
    const { send, token } = setup({ trustProxy: true });
    const secret = token({ kind: "person", name: "me" }).secret;
    const headers = {
      "x-forwarded-proto": "https",
      "x-forwarded-host": "ash.example",
      origin: "https://ash.example",
    };
    const res = await send("POST", "/session", { body: { token: secret }, headers });
    expect(res.status).toBe(201);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-ashlog_session=/);
    expect(setCookie).toContain("Secure");
    const cookie = setCookie.split(";")[0] ?? "";
    const write = await send("POST", "/boards", {
      cookie,
      headers,
      body: { key: "ASH", name: "A" },
    });
    expect(write.status).toBe(201);
    // The plain-http cookie name is not read over TLS.
    const plain = cookie.replace("__Host-", "");
    expect((await send("GET", "/boards", { cookie: plain, headers })).status).toBe(401);
  });
});
