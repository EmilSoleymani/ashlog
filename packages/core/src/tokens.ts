import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type Actor, checkActor, DEFAULT_PERSON } from "./actors.ts";
import { type Database, transact } from "./db/index.ts";
import { agents, apiTokens, meta, TOKEN_KINDS } from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import { parse } from "./issues.ts";

/** Days a token lives when the request names no expiry, and the longest allowed. */
export const DEFAULT_TOKEN_DAYS = 90;
export const MAX_TOKEN_DAYS = 365;
/** A token this close to expiry carries the `expires_soon` warning. */
const EXPIRES_SOON_DAYS = 7;
/** Last use is written at most this often per token, so reads stay reads. */
const LAST_USED_RESOLUTION_MS = 60_000;
const DAY_MS = 86_400_000;
const TOKEN_PREFIX = "ashlog_";
const SETUP_CODE_KEY = "setup_code_hash";

export const AGENT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$|^[a-z0-9]$/;
const HINT =
  "Name 1-100 characters; kind person or agent; an agent name is 1-64 lowercase letters, " +
  `digits and hyphens; expiresInDays 1-${MAX_TOKEN_DAYS}, or null for never.`;

export const TOKEN_WARNINGS = ["never_expires", "expires_soon"] as const;

export const TokenSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  kind: z.enum(TOKEN_KINDS),
  /** The agent an agent token belongs to; null for a person token. */
  agent: z.string().nullable(),
  /** A read-only person token is refused on every write. */
  readOnly: z.boolean(),
  /**
   * True on the person's last full person token (not read-only, not expired):
   * revoking it is refused with last_person_token.
   */
  lastPersonToken: z.boolean(),
  /** Null when it never expires. */
  expiresAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  warnings: z.array(z.enum(TOKEN_WARNINGS)),
});
export type Token = z.infer<typeof TokenSchema>;

/** The create response: the only place the secret ever appears. */
export const CreatedTokenSchema = TokenSchema.extend({ secret: z.string() });
export type CreatedToken = z.infer<typeof CreatedTokenSchema>;

const name = z.string().trim().min(1).max(100);
const expiresInDays = z.number().int().min(1).max(MAX_TOKEN_DAYS).nullable().optional();

export const CreateTokenSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("person"),
    name,
    readOnly: z.boolean().optional(),
    expiresInDays,
  }),
  z.object({
    kind: z.literal("agent"),
    name,
    /** The agent's name; made on first use, later tokens for it rotate its access. */
    agent: z.string().regex(AGENT_NAME_PATTERN),
    expiresInDays,
  }),
]);
export type CreateTokenInput = z.input<typeof CreateTokenSchema>;

export const SetupTokenSchema = z.object({
  code: z.string().min(1).max(200),
  name: name.optional(),
});
export type SetupTokenInput = z.input<typeof SetupTokenSchema>;

/** What a valid token speaks as. */
export interface TokenPrincipal {
  actor: Actor;
  tokenId: number;
  readOnly: boolean;
}

/** Only this hash of a secret is stored, for tokens and browser sessions alike. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function newSecret(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

type TokenRow = typeof apiTokens.$inferSelect;

function toToken(row: TokenRow, agent: string | null, now: Date, last = false): Token {
  const warnings: Token["warnings"] = [];
  if (row.expiresAt === null) warnings.push("never_expires");
  else if (Date.parse(row.expiresAt) - now.getTime() < EXPIRES_SOON_DAYS * DAY_MS) {
    warnings.push("expires_soon");
  }
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    agent,
    readOnly: row.readOnly,
    lastPersonToken: last,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    warnings,
  };
}

export const notRevoked = isNull(apiTokens.revokedAt);
export const notExpired = (now: Date) =>
  or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now.toISOString()));

/**
 * A full person token: a person token that is not read-only, revoked or expired.
 * Only these let a person back in (make tokens, sign in with full access).
 */
const fullPersonToken = (now: Date) =>
  and(eq(apiTokens.kind, "person"), eq(apiTokens.readOnly, false), notRevoked, notExpired(now));

/** The ids of the person's full person tokens. */
function fullPersonTokenIds(db: Database, personId: string, now: Date): number[] {
  return db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.personId, personId), fullPersonToken(now)))
    .all()
    .map((r) => r.id);
}

/** The id of the person's only full person token, when they have exactly one. */
function lastFullPersonTokenId(db: Database, personId: string, now: Date): number | undefined {
  const ids = fullPersonTokenIds(db, personId, now);
  return ids.length === 1 ? ids[0] : undefined;
}

function insertToken(
  db: Database,
  actor: Actor,
  input: z.output<typeof CreateTokenSchema>,
  now: Date,
): CreatedToken {
  const at = now.toISOString();
  let agentId: number | null = null;
  if (input.kind === "agent") {
    const found = db
      .select({ id: agents.id })
      .from(agents)
      .where(sql`lower(${agents.name}) = ${input.agent}`)
      .get();
    agentId =
      found?.id ??
      db
        .insert(agents)
        .values({ name: input.agent, ownerId: actor.id, createdAt: at })
        .returning({ id: agents.id })
        .get().id;
  }
  const days = input.expiresInDays === undefined ? DEFAULT_TOKEN_DAYS : input.expiresInDays;
  const secret = newSecret();
  const row = db
    .insert(apiTokens)
    .values({
      name: input.name,
      kind: input.kind,
      personId: actor.id,
      agentId,
      readOnly: input.kind === "person" && input.readOnly === true,
      secretHash: hashSecret(secret),
      expiresAt: days === null ? null : new Date(now.getTime() + days * DAY_MS).toISOString(),
      createdAt: at,
    })
    .returning()
    .get();
  const last = lastFullPersonTokenId(db, actor.id, now) === row.id;
  return { ...toToken(row, input.kind === "agent" ? input.agent : null, now, last), secret };
}

/** Makes a person or agent token. The secret is in the response and nowhere else. */
export function createToken(
  db: Database,
  actor: Actor,
  input: CreateTokenInput,
  now = new Date(),
): CreatedToken {
  requirePerson(actor);
  const parsed = parse(CreateTokenSchema, input, HINT);
  return db.transaction(() => insertToken(db, actor, parsed, now));
}

/** Every token the person made that is not revoked, oldest first; expired ones included. */
export function listTokens(db: Database, actor: Actor, now = new Date()): Token[] {
  requirePerson(actor);
  const last = lastFullPersonTokenId(db, actor.id, now);
  return db
    .select({ token: apiTokens, agent: agents.name })
    .from(apiTokens)
    .leftJoin(agents, eq(agents.id, apiTokens.agentId))
    .where(and(eq(apiTokens.personId, actor.id), notRevoked))
    .orderBy(asc(apiTokens.id))
    .all()
    .map((r) => toToken(r.token, r.agent, now, r.token.id === last));
}

/**
 * Revokes a token. The next request carrying it fails. The person's last full
 * person token is refused (last_person_token): without it they could not get
 * back in. Read-only, agent and expired tokens can always be revoked.
 */
export function revokeToken(db: Database, actor: Actor, id: number, now = new Date()): void {
  requirePerson(actor);
  transact(db, () => {
    const mine = and(eq(apiTokens.id, id), eq(apiTokens.personId, actor.id), notRevoked);
    const row = db.select().from(apiTokens).where(mine).get();
    if (!row)
      throw notFound(`No token ${id}, or it is already revoked.`, "List them: GET /tokens.");
    if (lastFullPersonTokenId(db, actor.id, now) === id) {
      throw new AshlogError(
        "last_person_token",
        `Token ${id} ("${row.name}") is your last full-access person token; revoking it would lock you out.`,
        "Make another person token first, then revoke this one.",
      );
    }
    db.update(apiTokens).set({ revokedAt: now.toISOString() }).where(mine).run();
  });
}

export function unauthorized(
  message: string,
  hint = "Send a valid API token as `Authorization: Bearer <token>`. Make one with POST /tokens.",
): AshlogError {
  return new AshlogError("unauthorized", message, hint);
}

/** Tokens are a person's business: agents can neither make, list nor revoke them (ADR 0009). */
function requirePerson(actor: Actor): void {
  if (checkActor(actor).kind !== "person") {
    throw new AshlogError(
      "person_only",
      "Only a person can manage API tokens.",
      "Use a person token. An agent token cannot make, list or revoke tokens.",
    );
  }
}

/** Finds who a token's secret speaks as. Revoked, expired and unknown secrets fail alike. */
export function authenticate(db: Database, secret: string, now = new Date()): TokenPrincipal {
  const found = db
    .select({ token: apiTokens, agent: agents.name })
    .from(apiTokens)
    .leftJoin(agents, eq(agents.id, apiTokens.agentId))
    .where(and(eq(apiTokens.secretHash, hashSecret(secret)), notRevoked, notExpired(now)))
    .get();
  if (!found) throw unauthorized("The API token is unknown, expired or revoked.");
  const { token, agent } = found;
  const at = now.toISOString();
  if (
    !token.lastUsedAt ||
    now.getTime() - Date.parse(token.lastUsedAt) >= LAST_USED_RESOLUTION_MS
  ) {
    db.update(apiTokens).set({ lastUsedAt: at }).where(eq(apiTokens.id, token.id)).run();
  }
  const actor: Actor =
    token.kind === "agent" && agent
      ? { kind: "agent", id: agent }
      : { kind: "person", id: token.personId };
  return { actor, tokenId: token.id, readOnly: token.readOnly };
}

/** Whether any full person token exists, install-wide. Read-only ones do not count. */
function hasPersonToken(db: Database, now: Date): boolean {
  return !!db.select({ id: apiTokens.id }).from(apiTokens).where(fullPersonToken(now)).get();
}

/**
 * Called on every server start. While no full person token exists (read-only
 * person tokens cannot make another, so they do not count), makes a new
 * one-time setup code (replacing any earlier one) and returns it for the console;
 * otherwise clears any old code and returns undefined. Only its hash is stored.
 */
export function issueSetupCode(db: Database, now = new Date()): string | undefined {
  return db.transaction(() => {
    db.delete(meta).where(eq(meta.key, SETUP_CODE_KEY)).run();
    if (hasPersonToken(db, now)) return undefined;
    const code = randomBytes(15).toString("base64url");
    db.insert(meta)
      .values({ key: SETUP_CODE_KEY, value: hashSecret(code) })
      .run();
    return code;
  });
}

/** Trades the setup code for the first person token. The code then stops working. */
export function exchangeSetupCode(
  db: Database,
  input: SetupTokenInput,
  now = new Date(),
): CreatedToken {
  const parsed = parse(SetupTokenSchema, input, "Send the code the server printed on start.");
  return transact(db, () => {
    const stored = db.select().from(meta).where(eq(meta.key, SETUP_CODE_KEY)).get();
    const given = Buffer.from(hashSecret(parsed.code));
    if (!stored || hasPersonToken(db, now) || !timingSafeEqual(Buffer.from(stored.value), given)) {
      throw unauthorized(
        "The setup code is wrong or already used.",
        "Use the code the server printed on its last start. It is printed only while no full-access person token exists.",
      );
    }
    db.delete(meta).where(eq(meta.key, SETUP_CODE_KEY)).run();
    return insertToken(
      db,
      DEFAULT_PERSON,
      { kind: "person", name: parsed.name ?? "First token" },
      now,
    );
  });
}
