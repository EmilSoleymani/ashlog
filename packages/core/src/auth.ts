import type { Database } from "./db/index.ts";
import { AshlogError } from "./errors.ts";
import { authenticate, type TokenPrincipal, unauthorized } from "./tokens.ts";

/** HTTP methods that only read. Every other method is a write, for every route, now and later. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isWriteMethod(method: string): boolean {
  return !READ_METHODS.has(method.toUpperCase());
}

/**
 * The check every request goes through: a bearer token that is live, and not
 * read-only when the request writes. Returns who the request speaks as.
 */
export function authorize(
  db: Database,
  authorization: string | undefined,
  method: string,
  now = new Date(),
): TokenPrincipal {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? "");
  if (!match?.[1]) throw unauthorized("This route needs an API token.");
  const principal = authenticate(db, match[1], now);
  if (principal.readOnly && isWriteMethod(method)) {
    throw new AshlogError(
      "token_read_only",
      "This token is read-only, so it cannot make changes.",
      "Use a person token that is not read-only for writes.",
    );
  }
  return principal;
}

/**
 * Counts bad tokens and setup codes per client. After `max` within `windowMs`,
 * the client's bad attempts get rate_limited until the window ends. A valid
 * token still passes: secrets are 256-bit, so locking out good callers adds no
 * safety, and behind a tunnel every caller shares one address.
 */
export class BadTokenLimiter {
  readonly max: number;
  readonly windowMs: number;
  #seen = new Map<string, { count: number; since: number }>();

  constructor(max = 10, windowMs = 15 * 60_000) {
    this.max = max;
    this.windowMs = windowMs;
  }

  #entry(client: string, now: number) {
    const entry = this.#seen.get(client);
    if (entry && now - entry.since < this.windowMs) return entry;
    this.#seen.delete(client);
    return undefined;
  }

  /** Throws rate_limited when the client used up its bad attempts. */
  check(client: string, now = Date.now()): void {
    const entry = this.#entry(client, now);
    if (entry && entry.count >= this.max) {
      const wait = Math.ceil((entry.since + this.windowMs - now) / 1000);
      throw new AshlogError(
        "rate_limited",
        "Too many bad API tokens from this client.",
        `Wait ${wait} seconds, then send a valid token.`,
      );
    }
  }

  /** Records one bad token or setup code. */
  fail(client: string, now = Date.now()): void {
    const entry = this.#entry(client, now);
    if (entry) entry.count += 1;
    else this.#seen.set(client, { count: 1, since: now });
  }
}
