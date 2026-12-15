import { randomBytes } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import { type Database, transact } from "./db/index.ts";
import { apiTokens, browserSessions } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import { parse } from "./issues.ts";
import {
  authenticate,
  exchangeSetupCode,
  hashSecret,
  notExpired,
  notRevoked,
  type TokenPrincipal,
  unauthorized,
} from "./tokens.ts";

/** A browser session lives this long at most, and never past its token's expiry (ADR 0019). */
export const BROWSER_SESSION_DAYS = 30;
const DAY_MS = 86_400_000;
/** The name of the person token a setup-code sign-in makes. */
export const WEB_SIGN_IN_TOKEN_NAME = "Web sign-in";

export const SignInSchema = z.union([
  z.object({ code: z.string().min(1).max(200) }).strict(),
  z.object({ token: z.string().min(1).max(200) }).strict(),
]);
export type SignInInput = z.input<typeof SignInSchema>;

/** What a browser session is, as the web UI may see it. Never its secret. */
export const BrowserSessionSchema = z.object({
  /** The person the session acts as. */
  person: z.string(),
  /** Copied from the token on every request: a read-only token makes a read-only session. */
  readOnly: z.boolean(),
  /** The id of the person token the session acts through; revoking it signs this browser out. */
  tokenId: z.number().int(),
  /** The name of the person token the session acts through. */
  tokenName: z.string(),
  expiresAt: z.string(),
});
export type BrowserSession = z.infer<typeof BrowserSessionSchema>;

export interface SignedIn {
  /** Goes only into the HttpOnly cookie; its hash is all that is stored. */
  secret: string;
  session: BrowserSession;
}

/** A live browser session's principal, plus when it ends. */
export interface SessionPrincipal extends TokenPrincipal {
  sessionId: number;
  expiresAt: string;
}

function newSessionSecret(): string {
  return randomBytes(32).toString("base64url");
}

function sessionEnd(tokenExpiresAt: string | null, now: Date): string {
  const max = new Date(now.getTime() + BROWSER_SESSION_DAYS * DAY_MS).toISOString();
  return tokenExpiresAt !== null && tokenExpiresAt < max ? tokenExpiresAt : max;
}

/**
 * Signs a person in to the web UI with the one-time setup code (which makes the
 * first person token) or with a person token. Agent tokens are refused: an agent
 * has no browser, and its calls must carry a run. Expired sessions are cleared.
 */
export function signIn(db: Database, input: SignInInput, now = new Date()): SignedIn {
  const parsed = parse(
    SignInSchema,
    input,
    "Send either { code } (the setup code the server printed) or { token } (a person token).",
  );
  return transact(db, () => {
    db.delete(browserSessions).where(lte(browserSessions.expiresAt, now.toISOString())).run();
    let tokenId: number;
    if ("code" in parsed) {
      tokenId = exchangeSetupCode(db, { code: parsed.code, name: WEB_SIGN_IN_TOKEN_NAME }, now).id;
    } else {
      const principal = authenticate(db, parsed.token, now);
      if (principal.actor.kind !== "person") {
        throw new AshlogError(
          "person_only",
          "An agent token cannot sign in to the web UI.",
          "Sign in with a person token, or with the setup code on a fresh install.",
        );
      }
      tokenId = principal.tokenId;
    }
    const token = db.select().from(apiTokens).where(eq(apiTokens.id, tokenId)).get();
    if (!token) throw unauthorized("The API token is unknown, expired or revoked.");
    const secret = newSessionSecret();
    const expiresAt = sessionEnd(token.expiresAt, now);
    db.insert(browserSessions)
      .values({ tokenId, secretHash: hashSecret(secret), expiresAt, createdAt: now.toISOString() })
      .run();
    return {
      secret,
      session: {
        person: token.personId,
        readOnly: token.readOnly,
        tokenId: token.id,
        tokenName: token.name,
        expiresAt,
      },
    };
  });
}

const SIGN_IN_AGAIN = "Sign in again on the web UI's sign-in page.";

/**
 * Finds who a browser session's cookie secret speaks as. Fails when the session
 * is unknown, signed out or past its end, or when its token is revoked or expired.
 */
export function authenticateSession(
  db: Database,
  secret: string,
  now = new Date(),
): SessionPrincipal {
  const found = db
    .select({ session: browserSessions, token: apiTokens })
    .from(browserSessions)
    .innerJoin(apiTokens, eq(apiTokens.id, browserSessions.tokenId))
    .where(
      and(
        eq(browserSessions.secretHash, hashSecret(secret)),
        gt(browserSessions.expiresAt, now.toISOString()),
        eq(apiTokens.kind, "person"),
        notRevoked,
        notExpired(now),
      ),
    )
    .get();
  if (!found) throw unauthorized("The browser session ended or is unknown.", SIGN_IN_AGAIN);
  const { session, token } = found;
  return {
    actor: { kind: "person", id: token.personId },
    tokenId: token.id,
    readOnly: token.readOnly,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  };
}

/** Describes a live browser session for the web UI. */
export function describeSession(db: Database, secret: string, now = new Date()): BrowserSession {
  const p = authenticateSession(db, secret, now);
  const token = db.select().from(apiTokens).where(eq(apiTokens.id, p.tokenId)).get();
  return {
    person: p.actor.id,
    readOnly: p.readOnly,
    tokenId: p.tokenId,
    tokenName: token?.name ?? "",
    expiresAt: p.expiresAt,
  };
}

/** Ends a browser session. Unknown or already ended secrets are ignored. */
export function signOut(db: Database, secret: string): void {
  db.delete(browserSessions)
    .where(eq(browserSessions.secretHash, hashSecret(secret)))
    .run();
}

/**
 * Cross-site request protection for browser sessions (ADR 0019), on top of the
 * cookie's SameSite=Strict. A write made with the cookie must carry an `Origin`
 * whose host is the host the request was sent to, or one of the allowed origins.
 * Sign-in passes `required: false`: a client without a browser sends no Origin,
 * but a foreign one is still refused.
 */
export function checkSessionOrigin(
  origin: string | undefined,
  host: string | undefined,
  allowed: readonly string[] = [],
  { required = true } = {},
): void {
  if (origin === undefined && !required) return;
  let url: URL | undefined;
  try {
    url = origin === undefined ? undefined : new URL(origin);
  } catch {
    url = undefined;
  }
  if (url && ((host !== undefined && url.host === host) || allowed.includes(url.origin))) return;
  throw new AshlogError(
    "origin_not_allowed",
    origin === undefined
      ? "A change made with a browser session must carry an Origin header."
      : `Changes from ${origin} are not allowed with this browser session.`,
    "Make changes from the Ashlog web UI itself, or send an API token instead of the cookie.",
  );
}
