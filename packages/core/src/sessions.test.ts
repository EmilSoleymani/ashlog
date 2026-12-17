import { describe, expect, it } from "vitest";
import { DEFAULT_PERSON } from "./actors.ts";
import { authorizeRequest } from "./auth.ts";
import { createTestDatabase } from "./db/index.ts";
import {
  authenticateSession,
  BROWSER_SESSION_DAYS,
  checkSessionOrigin,
  describeSession,
  signIn,
  signOut,
  WEB_SIGN_IN_TOKEN_NAME,
} from "./sessions.ts";
import { createToken, issueSetupCode, listTokens, revokeToken } from "./tokens.ts";

const fails = (fn: () => unknown, code: string) =>
  expect(fn).toThrow(expect.objectContaining({ code }));
const DAY = 86_400_000;
const now = new Date("2026-12-11T12:00:00.000Z");
const later = (days: number) => new Date(now.getTime() + days * DAY);

function personToken(db = createTestDatabase(), input: { readOnly?: boolean; days?: number } = {}) {
  const t = createToken(
    db,
    DEFAULT_PERSON,
    { kind: "person", name: "me", readOnly: input.readOnly, expiresInDays: input.days },
    now,
  );
  return { db, ...t };
}

describe("signIn", () => {
  it("trades a person token for a session that acts as that person", () => {
    const { db, secret, id } = personToken();
    const signed = signIn(db, { token: secret }, now);
    expect(signed.secret).not.toBe(secret);
    expect(signed.session).toEqual({
      person: DEFAULT_PERSON.id,
      readOnly: false,
      tokenId: id,
      tokenName: "me",
      expiresAt: later(BROWSER_SESSION_DAYS).toISOString(),
    });
    const p = authenticateSession(db, signed.secret, now);
    expect(p.actor).toEqual(DEFAULT_PERSON);
    expect(describeSession(db, signed.secret, now)).toEqual(signed.session);
  });

  it("trades the setup code once for a new person token and a session", () => {
    const db = createTestDatabase();
    const code = issueSetupCode(db, now) as string;
    const signed = signIn(db, { code }, now);
    expect(authenticateSession(db, signed.secret, now).actor).toEqual(DEFAULT_PERSON);
    expect(listTokens(db, DEFAULT_PERSON, now).map((t) => t.name)).toEqual([
      WEB_SIGN_IN_TOKEN_NAME,
    ]);
    fails(() => signIn(db, { code }, now), "unauthorized");
  });

  it("refuses agent tokens, bad tokens and bad input", () => {
    const db = createTestDatabase();
    const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "n1" }, now);
    expect(() => signIn(db, { token: agent.secret }, now)).toThrow(
      expect.objectContaining({ code: "person_only", message: expect.stringMatching(/agent/) }),
    );
    fails(() => signIn(db, { token: "ashlog_wrong" }, now), "unauthorized");
    fails(() => signIn(db, { code: "guess" }, now), "unauthorized");
    fails(() => signIn(db, {} as never, now), "validation_failed");
    fails(() => signIn(db, { code: "a", token: "b" } as never, now), "validation_failed");
  });

  it("never outlives its token", () => {
    const { db, secret } = personToken(undefined, { days: 3 });
    const signed = signIn(db, { token: secret }, now);
    expect(signed.session.expiresAt).toBe(later(3).toISOString());
    expect(authenticateSession(db, signed.secret, later(2)).actor).toEqual(DEFAULT_PERSON);
    fails(() => authenticateSession(db, signed.secret, later(3)), "unauthorized");
  });

  it("ends after BROWSER_SESSION_DAYS even when the token lives on", () => {
    const { db, secret } = personToken(undefined, { days: 365 });
    const signed = signIn(db, { token: secret }, now);
    authenticateSession(db, signed.secret, later(BROWSER_SESSION_DAYS - 1));
    fails(
      () => authenticateSession(db, signed.secret, later(BROWSER_SESSION_DAYS)),
      "unauthorized",
    );
  });
});

describe("ending sessions", () => {
  it("revoking the token ends every session made from it", () => {
    const { db, secret, id } = personToken();
    personToken(db);
    const a = signIn(db, { token: secret }, now);
    const b = signIn(db, { token: secret }, now);
    revokeToken(db, DEFAULT_PERSON, id, now);
    fails(() => authenticateSession(db, a.secret, now), "unauthorized");
    fails(() => authenticateSession(db, b.secret, now), "unauthorized");
  });

  it("signing out ends only that session", () => {
    const { db, secret } = personToken();
    const a = signIn(db, { token: secret }, now);
    const b = signIn(db, { token: secret }, now);
    signOut(db, a.secret);
    signOut(db, "unknown");
    fails(() => authenticateSession(db, a.secret, now), "unauthorized");
    expect(authenticateSession(db, b.secret, now).actor).toEqual(DEFAULT_PERSON);
  });
});

describe("authorizeRequest", () => {
  const host = "127.0.0.1:3000";
  const origin = `http://${host}`;

  it("prefers the bearer header and otherwise uses the session", () => {
    const { db, secret } = personToken();
    const { secret: session } = signIn(db, { token: secret }, now);
    const viaToken = authorizeRequest(
      db,
      { authorization: `Bearer ${secret}`, session: "bad", method: "GET" },
      now,
    );
    expect(viaToken.via).toBe("token");
    expect(authorizeRequest(db, { session, method: "GET" }, now).via).toBe("browser_session");
    fails(() => authorizeRequest(db, { method: "GET" }, now), "unauthorized");
    fails(() => authorizeRequest(db, { session: "bad", method: "GET" }, now), "unauthorized");
  });

  it("refuses session writes without the UI's own origin", () => {
    const { db, secret } = personToken();
    const { secret: session } = signIn(db, { token: secret }, now);
    const write = { session, method: "POST", host };
    expect(authorizeRequest(db, { ...write, origin }, now).actor).toEqual(DEFAULT_PERSON);
    fails(() => authorizeRequest(db, write, now), "origin_not_allowed");
    fails(
      () => authorizeRequest(db, { ...write, origin: "https://evil.test" }, now),
      "origin_not_allowed",
    );
    fails(() => authorizeRequest(db, { ...write, origin: "null" }, now), "origin_not_allowed");
    const allowed = {
      ...write,
      origin: "https://ash.example",
      allowedOrigins: ["https://ash.example"],
    };
    expect(authorizeRequest(db, allowed, now).via).toBe("browser_session");
    // Reads need no Origin.
    expect(
      authorizeRequest(db, { session, method: "GET", origin: "https://evil.test" }, now).via,
    ).toBe("browser_session");
  });

  it("keeps a read-only token's session read-only", () => {
    const { db, secret } = personToken(undefined, { readOnly: true });
    const { secret: session, session: info } = signIn(db, { token: secret }, now);
    expect(info.readOnly).toBe(true);
    expect(authorizeRequest(db, { session, method: "GET" }, now).readOnly).toBe(true);
    fails(
      () => authorizeRequest(db, { session, method: "PATCH", origin, host }, now),
      "token_read_only",
    );
  });
});

describe("checkSessionOrigin", () => {
  it("lets sign-in through without an Origin, but not with a foreign one", () => {
    expect(() => checkSessionOrigin(undefined, "h:1", [], { required: false })).not.toThrow();
    fails(
      () => checkSessionOrigin("http://other:1", "h:1", [], { required: false }),
      "origin_not_allowed",
    );
    expect(() => checkSessionOrigin("http://h:1", "h:1", [], { required: false })).not.toThrow();
  });
});
