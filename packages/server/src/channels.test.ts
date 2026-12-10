import { createTestDatabase, createToken, DEFAULT_PERSON, ephemeralSecretBox } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { testApp } from "./test-app.ts";

const DISCORD = "https://discord.com/api/webhooks/123/secret-token";

async function setup() {
  const db = createTestDatabase();
  const app = testApp(db, {
    channels: {
      box: ephemeralSecretBox(),
      env: { ASHLOG_SECRET_HOOK: "https://93.184.215.14/hook" },
      resolve: async (host) => (host === "discord.com" ? ["162.159.128.233"] : []),
    },
  });
  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
  return { db, send };
}

describe("notification channels over HTTP", () => {
  it("POST adds a channel with its secret masked; GET lists them", async () => {
    const { send } = await setup();
    const res = await send("POST", "/boards/ASH/channels", {
      kind: "discord",
      name: "Loud",
      events: ["question_asked"],
      secret: DISCORD,
    });
    expect(res.status).toBe(201);
    const channel = await res.json();
    expect(channel).toMatchObject({ kind: "discord", secret: "********", chatId: null });
    const list = await send("GET", "/boards/ASH/channels");
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).toContain('"name":"Loud"');
    expect(text).not.toContain("secret-token");
  });

  it("POST refuses private destinations and missing env variables", async () => {
    const { send } = await setup();
    const add = (secret: string) =>
      send("POST", "/boards/ASH/channels", {
        kind: "webhook",
        name: "x",
        events: ["run_dead"],
        secret,
      });
    const priv = await add("https://192.168.1.2/hook");
    expect(priv.status).toBe(400);
    expect(await priv.json()).toMatchObject({ code: "destination_private" });
    expect(await (await add("env:ASHLOG_SECRET_NOPE")).json()).toMatchObject({
      code: "secret_env_missing",
    });
    expect((await add("env:ASHLOG_SECRET_HOOK")).status).toBe(201);
  });

  it("PATCH replaces the secret and DELETE removes the channel", async () => {
    const { send } = await setup();
    const { id } = (await (
      await send("POST", "/boards/ASH/channels", {
        kind: "webhook",
        name: "x",
        events: ["run_dead"],
        secret: "env:ASHLOG_SECRET_HOOK",
      })
    ).json()) as { id: number };
    const patched = await send("PATCH", `/boards/ASH/channels/${id}`, {
      secret: "https://93.184.215.14/rotated",
      events: ["run_stale"],
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ secret: "********", events: ["run_stale"] });
    expect((await send("DELETE", `/boards/ASH/channels/${id}`)).status).toBe(204);
    expect((await send("DELETE", `/boards/ASH/channels/${id}`)).status).toBe(404);
  });

  it("refuses agent tokens", async () => {
    const { db, send } = await setup();
    const { secret } = createToken(db, DEFAULT_PERSON, {
      kind: "agent",
      name: "bot",
      agent: "night-loop",
    });
    const auth = { authorization: `Bearer ${secret}` };
    const run = await send(
      "POST",
      "/runs",
      { harness: "test", host: "h", sessionLink: "https://claude.ai/s/1" },
      auth,
    );
    const { id: runId } = (await run.json()) as { id: number };
    const res = await send("GET", "/boards/ASH/channels", undefined, {
      ...auth,
      "ashlog-run": String(runId),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "person_only" });
  });
});
