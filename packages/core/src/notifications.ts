import { createHmac } from "node:crypto";
import { asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "./actors.ts";
import { type BoardRow, getBoardRow } from "./board-rows.ts";
import { type ChannelContext, getChannelRow, requireChannelPerson } from "./channels.ts";
import type { Database } from "./db/index.ts";
import {
  agents,
  boards,
  type CHANNEL_EVENTS,
  type GITHUB_FAILURES,
  githubConnections,
  NOTIFICATION_PURPOSES,
  notificationAttempts,
  notificationChannels,
  questions,
  runs,
} from "./db/schema.ts";
import { checkDestination } from "./destinations.ts";
import { getIssue, type Issue } from "./issues.ts";

// Sending notifications (CONTEXT.md: Notification channel, ADR 0005). A
// hand-back with questions, a stale run, a dead run and a new CI failure issue
// each send one message to every channel on the issue's board that takes that
// event; a GitHub connection that starts failing belongs to no board, so it goes
// to every channel that takes it, on every board that is not archived. Sends happen
// after the write that caused them, retry with backoff, log every attempt in
// notification_attempts, and never throw into the caller.

export type ChannelEvent = (typeof CHANNEL_EVENTS)[number];
export type NotificationPurpose = (typeof NOTIFICATION_PURPOSES)[number];

/** Something that happened that channels may hear about. */
export type Notice = IssueNotice | ConnectionNotice;

export interface IssueNotice {
  event: Exclude<ChannelEvent, "github_connection_failing">;
  issueId: number;
  /** The run it is about; ci_failure_reported has none. */
  runId?: number;
  /** question_asked: the questions the hand-back asked. */
  questionIds?: number[];
}

export interface ConnectionNotice {
  event: "github_connection_failing";
  connectionId: number;
}

/** The generic webhook body; Discord and Telegram get its `text`. */
export interface NotificationPayload {
  event: NotificationPurpose;
  sentAt: string;
  board: { key: string; name: string };
  issue: { key: string; title: string; url: string } | null;
  run: { id: number; agent: string; sessionLink: string } | null;
  questions: { id: number; question: string; recommended: string }[];
  /** github_connection_failing: the connection and what broke; else null. */
  githubConnection: {
    id: number;
    account: string;
    failure: { code: (typeof GITHUB_FAILURES)[number]; message: string; since: string };
    url: string;
  } | null;
  queueUrl: string;
  text: string;
}

/** Header names on generic webhook messages. */
export const SIGNATURE_HEADER = "ashlog-signature";
export const TIMESTAMP_HEADER = "ashlog-timestamp";
export const EVENT_HEADER = "ashlog-event";

/**
 * The signature a generic webhook receiver checks: `sha256=` and the hex
 * HMAC-SHA256, keyed with the channel's signing secret, of `<timestamp>.<body>`.
 */
export function signPayload(signingSecret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", signingSecret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export const NotificationAttemptSchema = z.object({
  id: z.number().int(),
  purpose: z.enum(NOTIFICATION_PURPOSES),
  /** The issue the message was about; null for a test message. */
  issueKey: z.string().nullable(),
  /** 1 for the first try, up to 4 after three retries. */
  attempt: z.number().int(),
  ok: z.boolean(),
  /** The receiver's HTTP status; null when no answer came. */
  status: z.number().int().nullable(),
  error: z.string().nullable(),
  at: z.string(),
});
export type NotificationAttempt = z.infer<typeof NotificationAttemptSchema>;

export const TestSendResultSchema = z.object({
  ok: z.boolean(),
  status: z.number().int().nullable(),
  error: z.string().nullable(),
});
export type TestSendResult = z.infer<typeof TestSendResultSchema>;

export interface NotifierOptions {
  /** Where links in messages point: the issue at <publicUrl>/issues/<key>, the queue at <publicUrl>/questions. */
  publicUrl: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Waits before each retry; three by default (ADR 0005). */
  retryDelaysMs?: readonly number[];
  timeoutMs?: number;
  /** Where failed attempts are reported besides the log table. */
  log?: (line: string) => void;
  clock?: () => Date;
}

export interface Notifier {
  /** Sends in the background; returns at once and never throws. */
  notify(notice: Notice): void;
  /** One test message to a channel, waited for, logged and reported. People only. */
  test(actor: Actor, boardKey: string, channelId: number): Promise<TestSendResult>;
  /** Resolves once every background send so far has finished. */
  settled(): Promise<void>;
}

export const DEFAULT_RETRY_DELAYS_MS = [2_000, 10_000, 60_000] as const;
const TIMEOUT_MS = 10_000;
const TEXT_MAX = { discord: 2000, telegram: 4096, webhook: 8000 } as const;
const ERROR_MAX = 300;

type ChannelRow = typeof notificationChannels.$inferSelect;
type Outcome = { ok: boolean; status: number | null; error: string | null };

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

export function createNotifier(
  db: Database,
  ctx: ChannelContext,
  options: NotifierOptions,
): Notifier {
  const send = options.fetch ?? fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const log = options.log ?? ((line: string) => console.error(line));
  const clock = options.clock ?? (() => new Date());
  const base = options.publicUrl.replace(/\/+$/, "");
  const queueUrl = `${base}/questions`;
  const pending = new Set<Promise<void>>();

  function payloadFor(notice: IssueNotice, issue: Issue, board: BoardRow): NotificationPayload {
    const run =
      notice.runId === undefined
        ? undefined
        : db
            .select({ id: runs.id, agent: agents.name, sessionLink: runs.sessionLink })
            .from(runs)
            .innerJoin(agents, eq(agents.id, runs.agentId))
            .where(eq(runs.id, notice.runId))
            .get();
    const asked = notice.questionIds?.length
      ? db
          .select({
            id: questions.id,
            question: questions.question,
            recommended: questions.recommended,
          })
          .from(questions)
          .where(inArray(questions.id, notice.questionIds))
          .all()
      : [];
    const url = `${base}/issues/${issue.key}`;
    const who = run ? `run ${run.id} (${run.agent})` : `run ${notice.runId}`;
    const head = {
      question_asked: `${issue.key} "${issue.title}" needs a person: ${who} asked ${asked.length} question${asked.length === 1 ? "" : "s"}.`,
      run_stale: `${issue.key} "${issue.title}": ${who} has gone quiet (stale). It still holds the claim.`,
      run_dead: `${issue.key} "${issue.title}": ${who} is dead. Its claim was released and the issue sent back.`,
      ci_failure_reported: `${issue.key} "${issue.title}" was filed for a CI failure on GitHub.`,
    }[notice.event];
    const lines = [
      head,
      ...asked.map((q) => `- ${q.question} (recommended: ${q.recommended})`),
      `Issue: ${url}`,
      `Question queue: ${queueUrl}`,
    ];
    return {
      event: notice.event,
      sentAt: clock().toISOString(),
      board: { key: board.key, name: board.name },
      issue: { key: issue.key, title: issue.title, url },
      run: run ?? null,
      questions: asked,
      githubConnection: null,
      queueUrl,
      text: lines.join("\n"),
    };
  }

  type FailingConnection = NonNullable<NotificationPayload["githubConnection"]>;

  function connectionPayload(connection: FailingConnection, board: BoardRow): NotificationPayload {
    return {
      event: "github_connection_failing",
      sentAt: clock().toISOString(),
      board: { key: board.key, name: board.name },
      issue: null,
      run: null,
      questions: [],
      githubConnection: connection,
      queueUrl,
      text: [
        `The GitHub connection for ${connection.account} is failing. ${connection.failure.message}`,
        "Pull request links and their last-known state are kept.",
        `Settings: ${connection.url}`,
      ].join("\n"),
    };
  }

  /** The request for one channel, or a reason it cannot be built. */
  async function requestFor(
    row: ChannelRow,
    payload: NotificationPayload,
    allowPrivate: boolean,
  ): Promise<{ url: string; init: RequestInit }> {
    const secret = row.secretEnv
      ? (ctx.env ?? process.env)[row.secretEnv]?.trim()
      : row.secretBox
        ? ctx.box.open(row.secretBox)
        : undefined;
    if (!secret) {
      throw new Error(
        row.secretEnv ? `The variable ${row.secretEnv} is not set.` : "The channel has no secret.",
      );
    }
    const text = clip(payload.text, TEXT_MAX[row.kind]);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (row.kind === "telegram") {
      const body = JSON.stringify({
        chat_id: row.chatId,
        text,
        link_preview_options: { is_disabled: true },
      });
      return {
        url: `https://api.telegram.org/bot${secret}/sendMessage`,
        init: { method: "POST", headers, body },
      };
    }
    // Checked again at send time: DNS may have changed since the channel was saved.
    await checkDestination(new URL(secret), allowPrivate, ctx.resolve);
    if (row.kind === "discord") {
      const body = JSON.stringify({ content: text, allowed_mentions: { parse: [] } });
      return { url: secret, init: { method: "POST", headers, body } };
    }
    if (!row.signingSecretBox) throw new Error("The webhook has no signing secret.");
    const body = JSON.stringify({ ...payload, text });
    const timestamp = String(Math.floor(Date.parse(payload.sentAt) / 1000));
    headers[EVENT_HEADER] = payload.event;
    headers[TIMESTAMP_HEADER] = timestamp;
    headers[SIGNATURE_HEADER] = signPayload(ctx.box.open(row.signingSecretBox), timestamp, body);
    return { url: secret, init: { method: "POST", headers, body } };
  }

  async function attempt(
    row: ChannelRow,
    payload: NotificationPayload,
    allowPrivate: boolean,
  ): Promise<Outcome> {
    try {
      const { url, init } = await requestFor(row, payload, allowPrivate);
      // No redirects: a receiver must not bounce the message to another address.
      const res = await send(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      });
      if (res.ok) {
        await res.body?.cancel();
        return { ok: true, status: res.status, error: null };
      }
      const detail = (await res.text().catch(() => "")).trim();
      return {
        ok: false,
        status: res.status,
        error: clip(`HTTP ${res.status}${detail ? `: ${detail}` : ""}`, ERROR_MAX),
      };
    } catch (err) {
      // Never the URL: it is the channel secret.
      const cause = (err as { cause?: { code?: string } }).cause?.code;
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: null,
        error: clip(cause ? `${message} (${cause})` : message, ERROR_MAX),
      };
    }
  }

  function record(
    row: ChannelRow,
    purpose: NotificationPurpose,
    issueId: number | null,
    n: number,
    out: Outcome,
  ) {
    db.insert(notificationAttempts)
      .values({
        channelId: row.id,
        purpose,
        issueId,
        attempt: n,
        ...out,
        at: clock().toISOString(),
      })
      .run();
    if (!out.ok) {
      log(
        `Notification ${purpose} to channel ${row.id} (${row.name}) failed, attempt ${n}: ${out.error}`,
      );
    }
  }

  async function deliver(
    row: ChannelRow,
    payload: NotificationPayload,
    issueId: number | null,
    allowPrivate: boolean,
  ) {
    for (let n = 1; ; n++) {
      const out = await attempt(row, payload, allowPrivate);
      record(row, payload.event, issueId, n, out);
      if (out.ok || n > delays.length) return;
      await sleep(delays[n - 1] as number);
    }
  }

  async function run(notice: Notice): Promise<void> {
    if (notice.event !== "github_connection_failing") {
      const issue = getIssue(db, notice.issueId);
      const board = getBoardRow(db, issue.boardKey);
      await sendTo(board, notice.event, issue.id, () => payloadFor(notice, issue, board));
      return;
    }
    const row = db
      .select()
      .from(githubConnections)
      .where(eq(githubConnections.id, notice.connectionId))
      .get();
    if (!row?.failure || !row.failingSince) return;
    const connection: FailingConnection = {
      id: row.id,
      account: row.account,
      failure: { code: row.failure, message: row.failureMessage ?? "", since: row.failingSince },
      url: `${base}/settings`,
    };
    const open = db.select().from(boards).where(isNull(boards.archivedAt)).all();
    await Promise.all(
      open.map((board) =>
        sendTo(board, notice.event, null, () => connectionPayload(connection, board)),
      ),
    );
  }

  /** Sends one message to each of the board's channels that takes the event. */
  async function sendTo(
    board: BoardRow,
    event: ChannelEvent,
    issueId: number | null,
    makePayload: () => NotificationPayload,
  ): Promise<void> {
    const subscribed = db
      .select()
      .from(notificationChannels)
      .where(eq(notificationChannels.boardId, board.id))
      .orderBy(asc(notificationChannels.id))
      .all()
      .filter((row) => (JSON.parse(row.events) as string[]).includes(event));
    if (subscribed.length === 0) return;
    const payload = makePayload();
    await Promise.all(
      subscribed.map((row) =>
        deliver(row, payload, issueId, board.allowPrivateDestinations).catch((err) =>
          log(`Notification to channel ${row.id} stopped: ${err}`),
        ),
      ),
    );
  }

  return {
    notify(notice) {
      const p = (async () => run(notice))().catch((err) =>
        log(`Notification ${notice.event} failed (${JSON.stringify(notice)}): ${err}`),
      );
      pending.add(p);
      p.finally(() => pending.delete(p));
    },
    async test(actor, boardKey, channelId) {
      requireChannelPerson(actor);
      const board = getBoardRow(db, boardKey);
      const row = getChannelRow(db, board, channelId);
      const payload: NotificationPayload = {
        event: "test",
        sentAt: clock().toISOString(),
        board: { key: board.key, name: board.name },
        issue: null,
        run: null,
        questions: [],
        githubConnection: null,
        queueUrl,
        text: `Test message from Ashlog: channel "${row.name}" on board ${board.key} works.\nQuestion queue: ${queueUrl}`,
      };
      const out = await attempt(row, payload, board.allowPrivateDestinations);
      record(row, "test", null, 1, out);
      return out;
    },
    async settled() {
      while (pending.size > 0) await Promise.all(pending);
    },
  };
}

/** A channel's delivery attempts, newest first. People only. */
export function listNotificationAttempts(
  db: Database,
  actor: Actor,
  boardKey: string,
  channelId: number,
  limit = 50,
): NotificationAttempt[] {
  requireChannelPerson(actor);
  const row = getChannelRow(db, getBoardRow(db, boardKey), channelId);
  return db
    .select()
    .from(notificationAttempts)
    .where(eq(notificationAttempts.channelId, row.id))
    .orderBy(desc(notificationAttempts.id))
    .limit(limit)
    .all()
    .map((a) => ({
      id: a.id,
      purpose: a.purpose,
      issueKey: a.issueId === null ? null : getIssue(db, a.issueId).key,
      attempt: a.attempt,
      ok: a.ok,
      status: a.status,
      error: a.error,
      at: a.at,
    }));
}
