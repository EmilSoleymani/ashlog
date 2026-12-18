import { randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { type Changes, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { type BoardRow, getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { CHANNEL_EVENTS, CHANNEL_KINDS, notificationChannels } from "./db/schema.ts";
import { checkDestination, type Resolver } from "./destinations.ts";
import { AshlogError, notFound, validationFailed } from "./errors.ts";
import { parse } from "./issues.ts";
import type { SecretBox } from "./secrets.ts";

export { CHANNEL_EVENTS, CHANNEL_KINDS };
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** What a sealed channel secret reads as. It is never shown again after saving. */
export const SECRET_MASK = "********";
const ENV_PREFIX = "env:";
const ENV_NAME = /^ASHLOG_SECRET_[A-Z0-9_]+$/;
const TELEGRAM_TOKEN = /^[0-9]+:[A-Za-z0-9_-]{20,}$/;
const TELEGRAM_CHAT = /^(-?[0-9]+|@[A-Za-z0-9_]{5,})$/;
const DISCORD_HOSTS = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];
const NAME_MAX = 100;
const HINT =
  `Name 1-${NAME_MAX} characters; kind ${CHANNEL_KINDS.join(", ")}; events any of ` +
  `${CHANNEL_EVENTS.join(", ")}; secret is the webhook URL (webhook, discord) or bot token ` +
  "(telegram), or env:ASHLOG_SECRET_<NAME>; chatId only for telegram; " +
  "rotateSigningSecret: true only for webhook.";

/** What the core needs beyond the database to save a channel secret. */
export interface ChannelContext {
  box: SecretBox;
  /** Where `env:` references are looked up; defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** Resolves destination hosts; defaults to DNS. */
  resolve?: Resolver;
}

export const ChannelSchema = z.object({
  id: z.number().int(),
  kind: z.enum(CHANNEL_KINDS),
  name: z.string(),
  events: z.array(z.enum(CHANNEL_EVENTS)),
  /** SECRET_MASK for a sealed secret, or the `env:` reference as saved. */
  secret: z.string(),
  /** The Telegram chat; null for the other kinds. */
  chatId: z.string().nullable(),
  /**
   * Generic webhooks: the key of the HMAC-SHA256 signature on every message.
   * Present only in the response that makes it (adding the channel, or
   * rotateSigningSecret); never shown again.
   */
  signingSecret: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Channel = z.infer<typeof ChannelSchema>;

const name = z.string().trim().min(1).max(NAME_MAX);
const events = z
  .array(z.enum(CHANNEL_EVENTS))
  .min(1)
  .transform((list) => CHANNEL_EVENTS.filter((e) => list.includes(e)));
const secret = z.string().trim().min(1);
const chatId = z.string().trim().min(1);

export const AddChannelSchema = z.object({
  kind: z.enum(CHANNEL_KINDS),
  name,
  events,
  secret,
  chatId: chatId.optional(),
});
export type AddChannelInput = z.input<typeof AddChannelSchema>;

/** The kind is fixed; a new secret replaces the old one, which is never shown. */
export const UpdateChannelSchema = z.object({
  name: name.optional(),
  events: events.optional(),
  secret: secret.optional(),
  chatId: chatId.optional(),
  /** Generic webhooks: replace the signing secret; the response shows the new one once. */
  rotateSigningSecret: z.literal(true).optional(),
});
export type UpdateChannelInput = z.input<typeof UpdateChannelSchema>;

type Row = typeof notificationChannels.$inferSelect;

export function requireChannelPerson(actor: Actor): void {
  if (checkActor(actor).kind !== "person") {
    throw new AshlogError(
      "person_only",
      "Only a person can see or set up notification channels.",
      "Ask a person to set them up in board settings or with a person token.",
    );
  }
}

const mask = (row: Pick<Row, "secretEnv">) =>
  row.secretEnv ? `${ENV_PREFIX}${row.secretEnv}` : SECRET_MASK;

/** A new signing secret for a generic webhook. */
function newSigningSecret(): string {
  return `ashsig_${randomBytes(32).toString("base64url")}`;
}

function toChannel(row: Row, signingSecret?: string): Channel {
  return {
    ...(signingSecret ? { signingSecret } : {}),
    id: row.id,
    kind: row.kind,
    name: row.name,
    events: JSON.parse(row.events),
    secret: mask(row),
    chatId: row.chatId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function getChannelRow(db: Database, board: BoardRow, id: number): Row {
  const row = db
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.id, id), eq(notificationChannels.boardId, board.id)))
    .get();
  if (!row) {
    throw notFound(
      `Board ${board.key} has no notification channel ${id}.`,
      `List them with GET /boards/${board.key}/channels.`,
    );
  }
  return row;
}

/** Checks a secret's value (a webhook URL or bot token) for the channel kind. */
async function checkValue(
  kind: ChannelKind,
  value: string,
  board: BoardRow,
  resolve: Resolver | undefined,
): Promise<void> {
  if (kind === "telegram") {
    if (!TELEGRAM_TOKEN.test(value)) {
      throw validationFailed(
        "That is not a Telegram bot token.",
        "Paste the token BotFather gave.",
      );
    }
    return; // always sent to api.telegram.org
  }
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url) throw validationFailed("The channel secret is not a URL.", HINT);
  if (url.username || url.password) {
    throw validationFailed("Webhook URLs cannot carry a user name or password.", HINT);
  }
  if (
    kind === "discord" &&
    url.protocol === "https:" &&
    (!DISCORD_HOSTS.includes(url.hostname) || !url.pathname.startsWith("/api/webhooks/"))
  ) {
    throw validationFailed(
      "That is not a Discord webhook URL.",
      "Copy it from the channel's Integrations > Webhooks settings: https://discord.com/api/webhooks/...",
    );
  }
  await checkDestination(url, board.allowPrivateDestinations, resolve);
}

/**
 * Reads an `env:ASHLOG_SECRET_*` reference: its variable name and value, or
 * undefined when `raw` is not a reference. Throws when the name is not allowed
 * or the variable is not set. GitHub connection tokens use it too.
 */
export function readEnvSecret(
  raw: string,
  env: Record<string, string | undefined> = process.env,
): { envName: string; value: string } | undefined {
  if (!raw.startsWith(ENV_PREFIX)) return undefined;
  const envName = raw.slice(ENV_PREFIX.length);
  if (!ENV_NAME.test(envName)) {
    throw new AshlogError(
      "secret_env_invalid",
      `"${envName}" is not an allowed variable for a channel secret.`,
      "Name a variable starting with ASHLOG_SECRET_ (capitals, digits, _), such as env:ASHLOG_SECRET_DISCORD.",
    );
  }
  const value = env[envName]?.trim();
  if (!value) {
    throw new AshlogError(
      "secret_env_missing",
      `The variable ${envName} is not set on the server.`,
      "Set it in the server's environment and restart Ashlog, then save again.",
    );
  }
  return { envName, value };
}

/** Checks a secret and turns it into what is stored: sealed, or an env reference. */
async function storeSecret(ctx: ChannelContext, kind: ChannelKind, raw: string, board: BoardRow) {
  const ref = readEnvSecret(raw, ctx.env);
  await checkValue(kind, ref?.value ?? raw, board, ctx.resolve);
  return ref
    ? { secretBox: null, secretEnv: ref.envName }
    : { secretBox: ctx.box.seal(raw), secretEnv: null };
}

function checkChat(kind: ChannelKind, chat: string | undefined, required: boolean): void {
  if (kind !== "telegram" && chat !== undefined) {
    throw validationFailed("Only Telegram channels have a chatId.", HINT);
  }
  if (kind === "telegram" && required && chat === undefined) {
    throw validationFailed("A Telegram channel needs a chatId.", HINT);
  }
  if (chat !== undefined && !TELEGRAM_CHAT.test(chat)) {
    throw validationFailed(
      `"${chat}" is not a Telegram chat id.`,
      "Use the numeric chat id (such as -1001234567890) or a public @channelname.",
    );
  }
}

/** A board's notification channels, oldest first, secrets masked. People only. */
export function listChannels(db: Database, actor: Actor, boardKey: string): Channel[] {
  requireChannelPerson(actor);
  const board = getBoardRow(db, boardKey);
  return db
    .select()
    .from(notificationChannels)
    .where(eq(notificationChannels.boardId, board.id))
    .orderBy(asc(notificationChannels.id))
    .all()
    .map((row) => toChannel(row));
}

/** Adds a notification channel to a board. People only. */
export async function addChannel(
  db: Database,
  ctx: ChannelContext,
  actor: Actor,
  boardKey: string,
  input: AddChannelInput,
  now = new Date(),
): Promise<Channel> {
  requireChannelPerson(actor);
  const board = getBoardRow(db, boardKey);
  const fields = parse(AddChannelSchema, input, HINT);
  checkChat(fields.kind, fields.chatId, true);
  const stored = await storeSecret(ctx, fields.kind, fields.secret, board);
  const at = now.toISOString();
  const signingSecret = fields.kind === "webhook" ? newSigningSecret() : undefined;
  return db.transaction(() => {
    const row = db
      .insert(notificationChannels)
      .values({
        boardId: board.id,
        kind: fields.kind,
        name: fields.name,
        events: JSON.stringify(fields.events),
        ...stored,
        chatId: fields.chatId ?? null,
        signingSecretBox: signingSecret ? ctx.box.seal(signingSecret) : null,
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    const channel = toChannel(row, signingSecret);
    const changes: Changes = {};
    for (const f of ["kind", "name", "events", "chatId", "secret"] as const) {
      if (channel[f] !== null) changes[f] = { from: null, to: channel[f] };
    }
    recordActivity(db, actor, {
      boardId: board.id,
      channelId: row.id,
      action: "channel.added",
      changes,
      at,
    });
    return channel;
  });
}

/** Renames a channel, changes its events or chat, or replaces its secret. People only. */
export async function updateChannel(
  db: Database,
  ctx: ChannelContext,
  actor: Actor,
  boardKey: string,
  id: number,
  input: UpdateChannelInput,
  now = new Date(),
): Promise<Channel> {
  requireChannelPerson(actor);
  const board = getBoardRow(db, boardKey);
  const fields = parse(UpdateChannelSchema, input, HINT);
  const before = getChannelRow(db, board, id);
  checkChat(before.kind, fields.chatId, false);
  if (fields.rotateSigningSecret && before.kind !== "webhook") {
    throw validationFailed("Only generic webhook channels have a signing secret.", HINT);
  }
  const signingSecret = fields.rotateSigningSecret ? newSigningSecret() : undefined;
  const stored =
    fields.secret === undefined
      ? { secretBox: before.secretBox, secretEnv: before.secretEnv }
      : await storeSecret(ctx, before.kind, fields.secret, board);
  const next = {
    name: fields.name ?? before.name,
    events: fields.events ? JSON.stringify(fields.events) : before.events,
    chatId: fields.chatId ?? before.chatId,
    ...stored,
    signingSecretBox: signingSecret ? ctx.box.seal(signingSecret) : before.signingSecretBox,
  };
  const changes: Changes = {};
  for (const f of ["name", "events", "chatId"] as const) {
    if (next[f] !== before[f]) {
      changes[f] =
        f === "events"
          ? { from: JSON.parse(before[f]), to: fields.events }
          : {
              from: before[f],
              to: next[f],
            };
    }
  }
  // A replaced secret is recorded, never its value.
  if (fields.secret !== undefined) {
    changes.secret = { from: mask(before), to: mask(stored) };
  }
  if (signingSecret) changes.signingSecret = { from: SECRET_MASK, to: SECRET_MASK };
  if (Object.keys(changes).length === 0) return toChannel(before);
  const at = now.toISOString();
  return db.transaction(() => {
    const row = db
      .update(notificationChannels)
      .set({ ...next, updatedAt: at })
      .where(eq(notificationChannels.id, before.id))
      .returning()
      .get();
    recordActivity(db, actor, {
      boardId: board.id,
      channelId: before.id,
      action: "channel.updated",
      changes,
      at,
    });
    return toChannel(row as Row, signingSecret);
  });
}

/** Removes a channel and its secret for good. People only. */
export function removeChannel(
  db: Database,
  actor: Actor,
  boardKey: string,
  id: number,
  now = new Date(),
): void {
  requireChannelPerson(actor);
  const board = getBoardRow(db, boardKey);
  db.transaction(() => {
    const channel = toChannel(getChannelRow(db, board, id));
    db.delete(notificationChannels).where(eq(notificationChannels.id, id)).run();
    recordActivity(db, actor, {
      boardId: board.id,
      channelId: id,
      action: "channel.removed",
      changes: { kind: { from: channel.kind, to: null }, name: { from: channel.name, to: null } },
      at: now.toISOString(),
    });
  });
}
