import { describe, expect, it } from "vitest";
import { notificationAttempts } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  addChannel,
  type ChannelContext,
  claimNext,
  createBoard,
  createIssue,
  createNotifier,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  EVENT_HEADER,
  ephemeralSecretBox,
  firstColumnId,
  getIssue,
  handBack,
  listNotificationAttempts,
  type NotificationPayload,
  type NotifierOptions,
  removeChannel,
  SIGNATURE_HEADER,
  signPayload,
  startRun,
  sweepRuns,
  TIMESTAMP_HEADER,
  updateBoard,
  updateChannel,
  updateIssue,
} from "./index.ts";

const t0 = new Date("2026-12-10T10:00:00Z");
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };
const NIGHT: Actor = { kind: "agent", id: "night-loop" };
const HOOK = "https://hooks.example.com/ashlog";
const DISCORD = "https://discord.com/api/webhooks/1/abc";
const BOT = "123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
const QUESTION = {
  question: "Which colour?",
  options: [
    { label: "Red", consequence: "It is red." },
    { label: "Blue", consequence: "It is blue." },
  ],
  recommended: "Blue",
  reason: "Calmer.",
};

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * A fake receiver: records every request and answers with the next status in
 * `script` (200 once it runs out); a status of 0 throws like a network failure.
 */
function receiver(script: number[] = []) {
  const sent: Sent[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent.push({
      url,
      headers: Object.fromEntries(Object.entries(init.headers as Record<string, string>)),
      body: init.body as string,
    });
    const status = script.shift() ?? 200;
    if (status === 0) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    return new Response(status === 200 ? "ok" : "nope", { status });
  }) as unknown as typeof fetch;
  return { sent, fetch: fakeFetch };
}

async function setup(script: number[] = [], options: Partial<NotifierOptions> = {}) {
  const db = createTestDatabase();
  createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop" });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" }, t0);
  createBoard(db, DEFAULT_PERSON, { key: "GAME", name: "Game" }, t0);
  createIssue(
    db,
    DEFAULT_PERSON,
    "ASH",
    { type: "task", title: "Build it", columnId: firstColumnId(db, "ASH", "todo") },
    t0,
  );
  updateIssue(db, DEFAULT_PERSON, "ASH-1", { readiness: "ready_for_agent" }, t0);
  const ctx: ChannelContext = {
    box: ephemeralSecretBox(),
    env: {},
    resolve: async () => ["93.184.215.14"],
  };
  const fake = receiver(script);
  const waits: number[] = [];
  const logged: string[] = [];
  const notifier = createNotifier(db, ctx, {
    publicUrl: "https://ashlog.example/",
    fetch: fake.fetch,
    sleep: async (ms) => {
      waits.push(ms);
    },
    log: (line) => logged.push(line),
    clock: () => t0,
    ...options,
  });
  const claim = (): Actor => {
    const actor = { ...NIGHT, runId: startRun(db, NIGHT, RUN, t0).id };
    expect(claimNext(db, actor, { boards: ["ASH"] }, t0).code).toBe("claimed");
    return actor;
  };
  const add = (input: Parameters<typeof addChannel>[4], board = "ASH") =>
    addChannel(db, ctx, DEFAULT_PERSON, board, input);
  const attempts = () => db.select().from(notificationAttempts).all();
  return { db, ctx, notifier, claim, add, attempts, waits, logged, ...fake };
}

const payloadOf = (s: Sent) => JSON.parse(s.body) as NotificationPayload;

describe("notifications", () => {
  it("send one message per hand-back with questions, only to channels taking question_asked", async () => {
    const { db, notifier, claim, add, sent } = await setup();
    await add({ kind: "discord", name: "loud", events: ["question_asked"], secret: DISCORD });
    await add({
      kind: "discord",
      name: "muted",
      events: ["run_stale", "run_dead"],
      secret: DISCORD,
    });
    await add(
      { kind: "discord", name: "other", events: ["question_asked"], secret: DISCORD },
      "GAME",
    );
    const actor = claim();
    handBack(
      db,
      actor,
      {
        outcome: "needs_person",
        summary: "Stuck.",
        questions: [QUESTION, { ...QUESTION, question: "Size?" }],
      },
      at(1),
      notifier,
    );
    await notifier.settled();
    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0]?.body ?? "{}");
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toContain('ASH-1 "Build it" needs a person');
    expect(body.content).toContain("asked 2 questions");
    expect(body.content).toContain("- Which colour? (recommended: Blue)");
    expect(body.content).toContain("Issue: https://ashlog.example/issues/ASH-1");
    expect(body.content).toContain("Question queue: https://ashlog.example/questions");
  });

  it("send nothing for a hand-back without questions", async () => {
    const { db, notifier, claim, add, sent } = await setup();
    await add({ kind: "discord", name: "loud", events: ["question_asked"], secret: DISCORD });
    handBack(db, claim(), { outcome: "needs_person", summary: "Over to you." }, at(1), notifier);
    await notifier.settled();
    expect(sent).toHaveLength(0);
  });

  it("send one message when a run goes stale and one when it dies", async () => {
    const { db, notifier, claim, add, sent } = await setup();
    await add({
      kind: "discord",
      name: "muted",
      events: ["run_stale", "run_dead"],
      secret: DISCORD,
    });
    await add({ kind: "discord", name: "dead only", events: ["run_dead"], secret: DISCORD });
    const actor = claim();
    sweepRuns(db, at(60), notifier);
    sweepRuns(db, at(61), notifier);
    await notifier.settled();
    expect(sent.map((s) => JSON.parse(s.body).content)).toEqual([
      expect.stringContaining(`run ${actor.runId} (night-loop) has gone quiet (stale)`),
    ]);
    sweepRuns(db, at(720), notifier);
    sweepRuns(db, at(721), notifier);
    await notifier.settled();
    expect(sent.slice(1).map((s) => JSON.parse(s.body).content)).toEqual([
      expect.stringContaining("is dead. Its claim was released"),
      expect.stringContaining("is dead. Its claim was released"),
    ]);
  });

  it("send nothing for a quiet run that holds no issue", async () => {
    const { db, notifier, add, sent } = await setup();
    await add({
      kind: "discord",
      name: "muted",
      events: ["run_stale", "run_dead"],
      secret: DISCORD,
    });
    startRun(db, NIGHT, RUN, t0);
    sweepRuns(db, at(60), notifier);
    sweepRuns(db, at(720), notifier);
    await notifier.settled();
    expect(sent).toHaveLength(0);
  });

  it("send a CI failure only to channels taking ci_failure_reported, without a run", async () => {
    const { db, notifier, add, sent } = await setup();
    await add({ kind: "webhook", name: "ci", events: ["ci_failure_reported"], secret: HOOK });
    await add({
      kind: "discord",
      name: "rest",
      events: ["question_asked", "run_stale", "run_dead"],
      secret: DISCORD,
    });
    notifier.notify({ event: "ci_failure_reported", issueId: getIssue(db, "ASH-1").id });
    await notifier.settled();
    expect(sent).toHaveLength(1);
    expect(payloadOf(sent[0] as Sent)).toMatchObject({
      event: "ci_failure_reported",
      issue: { key: "ASH-1" },
      run: null,
      questions: [],
      text: expect.stringContaining('ASH-1 "Build it" was filed for a CI failure on GitHub.'),
    });
  });

  it("post Telegram messages to the bot's chat", async () => {
    const { db, notifier, claim, add, sent } = await setup();
    await add({
      kind: "telegram",
      name: "phone",
      events: ["run_stale"],
      secret: BOT,
      chatId: "-100123",
    });
    claim();
    sweepRuns(db, at(60), notifier);
    await notifier.settled();
    expect(sent[0]?.url).toBe(`https://api.telegram.org/bot${BOT}/sendMessage`);
    const body = JSON.parse(sent[0]?.body ?? "{}");
    expect(body).toMatchObject({ chat_id: "-100123", link_preview_options: { is_disabled: true } });
    expect(body.text).toContain("Issue: https://ashlog.example/issues/ASH-1");
  });

  it("sign generic webhooks with the channel's HMAC-SHA256 secret", async () => {
    const { db, ctx, notifier, claim, add, sent } = await setup();
    const channel = await add({
      kind: "webhook",
      name: "hook",
      events: ["question_asked"],
      secret: HOOK,
    });
    const secret = channel.signingSecret as string;
    expect(secret).toMatch(/^ashsig_/);
    const actor = claim();
    handBack(
      db,
      actor,
      { outcome: "needs_person", summary: "?", questions: [QUESTION] },
      at(1),
      notifier,
    );
    await notifier.settled();
    const [msg] = sent as [Sent];
    expect(msg.url).toBe(HOOK);
    expect(msg.headers[EVENT_HEADER]).toBe("question_asked");
    const ts = msg.headers[TIMESTAMP_HEADER] as string;
    expect(ts).toBe(String(t0.getTime() / 1000));
    expect(msg.headers[SIGNATURE_HEADER]).toBe(signPayload(secret, ts, msg.body));
    expect(msg.headers[SIGNATURE_HEADER]).not.toBe(signPayload("wrong", ts, msg.body));
    expect(payloadOf(msg)).toMatchObject({
      event: "question_asked",
      board: { key: "ASH", name: "Ashlog" },
      issue: { key: "ASH-1", title: "Build it", url: "https://ashlog.example/issues/ASH-1" },
      run: { id: actor.runId, agent: "night-loop", sessionLink: "https://s/1" },
      questions: [{ question: "Which colour?", recommended: "Blue" }],
      queueUrl: "https://ashlog.example/questions",
    });
    // Rotating gives a new secret, shown once, and later messages use it.
    const rotated = await updateChannel(db, ctx, DEFAULT_PERSON, "ASH", channel.id, {
      rotateSigningSecret: true,
    });
    expect(rotated.signingSecret).toMatch(/^ashsig_/);
    expect(rotated.signingSecret).not.toBe(secret);
    await notifier.test(DEFAULT_PERSON, "ASH", channel.id);
    const last = sent.at(-1) as Sent;
    const lastTs = last.headers[TIMESTAMP_HEADER] as string;
    expect(last.headers[SIGNATURE_HEADER]).toBe(
      signPayload(rotated.signingSecret as string, lastTs, last.body),
    );
  });

  it("show the signing secret only when it is made", async () => {
    const { db, ctx, add } = await setup();
    const hook = await add({ kind: "webhook", name: "hook", events: ["run_dead"], secret: HOOK });
    const discord = await add({
      kind: "discord",
      name: "d",
      events: ["run_dead"],
      secret: DISCORD,
    });
    expect(discord.signingSecret).toBeUndefined();
    const renamed = await updateChannel(db, ctx, DEFAULT_PERSON, "ASH", hook.id, { name: "x" });
    expect(renamed.signingSecret).toBeUndefined();
    await expect(
      updateChannel(db, ctx, DEFAULT_PERSON, "ASH", discord.id, { rotateSigningSecret: true }),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("retry 3 times with backoff and log every attempt", async () => {
    const { db, notifier, claim, add, attempts, waits, logged } = await setup([500, 0, 503, 500]);
    const channel = await add({
      kind: "discord",
      name: "loud",
      events: ["run_stale"],
      secret: DISCORD,
    });
    claim();
    sweepRuns(db, at(60), notifier);
    await notifier.settled();
    expect(waits).toEqual([2_000, 10_000, 60_000]);
    expect(attempts().map((a) => [a.attempt, a.ok, a.status, a.purpose])).toEqual([
      [1, false, 500, "run_stale"],
      [2, false, null, "run_stale"],
      [3, false, 503, "run_stale"],
      [4, false, 500, "run_stale"],
    ]);
    expect(attempts()[0]?.error).toBe("HTTP 500: nope");
    expect(attempts()[1]?.error).toBe("fetch failed (ECONNREFUSED)");
    expect(logged).toHaveLength(4);
    expect(listNotificationAttempts(db, DEFAULT_PERSON, "ASH", channel.id)[0]).toMatchObject({
      attempt: 4,
      issueKey: "ASH-1",
    });
  });

  it("stop retrying after a success", async () => {
    const { db, notifier, claim, add, attempts, waits } = await setup([500]);
    await add({ kind: "discord", name: "loud", events: ["run_stale"], secret: DISCORD });
    claim();
    sweepRuns(db, at(60), notifier);
    await notifier.settled();
    expect(waits).toEqual([2_000]);
    expect(attempts().map((a) => a.ok)).toEqual([false, true]);
  });

  it("never delay or fail the hand-back or the sweep when the receiver fails", async () => {
    let release = () => {};
    const hanging = new Promise<void>((done) => {
      release = done;
    });
    const { db, notifier, claim, add, attempts } = await setup([], {
      fetch: (async () => {
        await hanging;
        throw new Error("receiver down");
      }) as unknown as typeof fetch,
    });
    await add({
      kind: "discord",
      name: "loud",
      events: ["question_asked", "run_dead"],
      secret: DISCORD,
    });
    const actor = claim();
    const out = handBack(
      db,
      actor,
      { outcome: "needs_person", summary: "?", questions: [QUESTION] },
      at(1),
      notifier,
    );
    expect(out.issue.readiness).toBe("needs_info");
    createIssue(
      db,
      DEFAULT_PERSON,
      "ASH",
      { type: "task", title: "Then this", columnId: firstColumnId(db, "ASH", "todo") },
      at(2),
    );
    updateIssue(db, DEFAULT_PERSON, "ASH-2", { readiness: "ready_for_agent" }, at(2));
    const second = { ...NIGHT, runId: startRun(db, NIGHT, RUN, at(2)).id };
    expect(claimNext(db, second, { boards: ["ASH"] }, at(2)).code).toBe("claimed");
    expect(sweepRuns(db, at(800), notifier).dead).toContain(second.runId);
    expect(attempts()).toHaveLength(0); // both still waiting on the receiver
    release();
    await notifier.settled();
    expect(attempts().every((a) => !a.ok && a.error === "receiver down")).toBe(true);
  });

  it("refuse a private destination at send time unless the board allows it", async () => {
    const { db, ctx, notifier, claim, add, attempts, sent } = await setup([], {
      retryDelaysMs: [],
    });
    await add({ kind: "webhook", name: "hook", events: ["run_stale"], secret: HOOK });
    ctx.resolve = async () => ["10.0.0.5"]; // DNS changed after the channel was saved
    claim();
    sweepRuns(db, at(60), notifier);
    await notifier.settled();
    expect(sent).toHaveLength(0);
    expect(attempts()[0]?.error).toContain("private");
    updateBoard(db, DEFAULT_PERSON, "ASH", { allowPrivateDestinations: true });
    const out = await notifier.test(DEFAULT_PERSON, "ASH", 1);
    expect(out).toEqual({ ok: true, status: 200, error: null });
  });

  it("fail without sending when an env: secret's variable is gone", async () => {
    const { db, ctx, notifier, attempts, sent } = await setup();
    ctx.env = { ASHLOG_SECRET_HOOK: DISCORD };
    const channel = await addChannel(db, ctx, DEFAULT_PERSON, "ASH", {
      kind: "discord",
      name: "env",
      events: ["run_dead"],
      secret: "env:ASHLOG_SECRET_HOOK",
    });
    ctx.env = {};
    const out = await notifier.test(DEFAULT_PERSON, "ASH", channel.id);
    expect(out).toEqual({
      ok: false,
      status: null,
      error: "The variable ASHLOG_SECRET_HOOK is not set.",
    });
    expect(sent).toHaveLength(0);
    expect(attempts()).toHaveLength(1);
  });
});

describe("send test message", () => {
  it("sends once to the channel and reports the result", async () => {
    const { notifier, add, sent, attempts, waits } = await setup([404]);
    const channel = await add({
      kind: "discord",
      name: "loud",
      events: ["run_dead"],
      secret: DISCORD,
    });
    expect(await notifier.test(DEFAULT_PERSON, "ASH", channel.id)).toEqual({
      ok: false,
      status: 404,
      error: "HTTP 404: nope",
    });
    expect(await notifier.test(DEFAULT_PERSON, "ASH", channel.id)).toEqual({
      ok: true,
      status: 200,
      error: null,
    });
    expect(waits).toEqual([]);
    expect(JSON.parse(sent[1]?.body ?? "{}").content).toContain(
      'Test message from Ashlog: channel "loud" on board ASH works.',
    );
    expect(attempts().map((a) => [a.purpose, a.issueId, a.ok])).toEqual([
      ["test", null, false],
      ["test", null, true],
    ]);
  });

  it("is for people only, and only for the board's own channels", async () => {
    const { notifier, add } = await setup();
    const channel = await add({
      kind: "discord",
      name: "loud",
      events: ["run_dead"],
      secret: DISCORD,
    });
    const agent: Actor = { kind: "agent", id: "night-loop", runId: 1 };
    await expect(notifier.test(agent, "ASH", channel.id)).rejects.toMatchObject({
      code: "person_only",
    });
    await expect(notifier.test(DEFAULT_PERSON, "GAME", channel.id)).rejects.toBeInstanceOf(
      AshlogError,
    );
  });

  it("logs are removed with their channel", async () => {
    const { db, notifier, add, attempts } = await setup();
    const channel = await add({
      kind: "discord",
      name: "loud",
      events: ["run_dead"],
      secret: DISCORD,
    });
    await notifier.test(DEFAULT_PERSON, "ASH", channel.id);
    expect(attempts()).toHaveLength(1);
    removeChannel(db, DEFAULT_PERSON, "ASH", channel.id);
    expect(attempts()).toHaveLength(0);
  });
});
