import { describe, expect, it } from "vitest";
import { DEFAULT_PERSON } from "./actors.ts";
import { createTestDatabase } from "./db/index.ts";
import { apiTokens } from "./db/schema.ts";
import {
  authenticate,
  createToken,
  exchangeSetupCode,
  issueSetupCode,
  listTokens,
  revokeToken,
} from "./tokens.ts";

const NOW = new Date("2026-12-09T00:00:00.000Z");
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const fails = (fn: () => unknown, code: string) =>
  expect(fn).toThrow(expect.objectContaining({ code }));

describe("API tokens", () => {
  it("shows the secret once and stores only its SHA-256 hash", () => {
    const db = createTestDatabase();
    const t = createToken(db, DEFAULT_PERSON, { kind: "person", name: "laptop" }, NOW);
    expect(t.secret).toMatch(/^ashlog_[A-Za-z0-9_-]{43}$/);
    const row = db.select().from(apiTokens).get();
    expect(row?.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(t.secret);
    expect(listTokens(db, DEFAULT_PERSON, NOW)[0]).not.toHaveProperty("secret");
  });

  it("expires in 90 days by default, at most 1 year, or never with a warning", () => {
    const db = createTestDatabase();
    const make = (expiresInDays?: number | null) =>
      createToken(db, DEFAULT_PERSON, { kind: "person", name: "t", expiresInDays }, NOW);
    expect(make().expiresAt).toBe(later(90).toISOString());
    expect(make(365).expiresAt).toBe(later(365).toISOString());
    const never = make(null);
    expect(never).toMatchObject({ expiresAt: null, warnings: ["never_expires"] });
    expect(make(3).warnings).toEqual(["expires_soon"]);
    fails(() => make(366), "validation_failed");
    fails(() => make(0), "validation_failed");
  });

  it("refuses expired and revoked tokens and accepts live ones", () => {
    const db = createTestDatabase();
    const t = createToken(db, DEFAULT_PERSON, { kind: "person", name: "t", expiresInDays: 1 }, NOW);
    expect(authenticate(db, t.secret, NOW).actor).toEqual(DEFAULT_PERSON);
    fails(() => authenticate(db, t.secret, later(1)), "unauthorized");
    fails(() => authenticate(db, "ashlog_nope", NOW), "unauthorized");
    const r = createToken(db, DEFAULT_PERSON, { kind: "person", name: "r" }, NOW);
    revokeToken(db, DEFAULT_PERSON, r.id, NOW);
    fails(() => authenticate(db, r.secret, NOW), "unauthorized");
    fails(() => revokeToken(db, DEFAULT_PERSON, r.id, NOW), "not_found");
  });

  it("lists name, kind, agent, expiry and last use, without revoked tokens", () => {
    const db = createTestDatabase();
    const p = createToken(
      db,
      DEFAULT_PERSON,
      { kind: "person", name: "phone", readOnly: true },
      NOW,
    );
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: "night", agent: "night-loop-2" }, NOW);
    createToken(db, DEFAULT_PERSON, { kind: "person", name: "laptop" }, NOW);
    const gone = createToken(db, DEFAULT_PERSON, { kind: "person", name: "old" }, NOW);
    revokeToken(db, DEFAULT_PERSON, gone.id, NOW);
    authenticate(db, p.secret, later(1));
    expect(listTokens(db, DEFAULT_PERSON, later(1))).toMatchObject([
      {
        name: "phone",
        kind: "person",
        agent: null,
        readOnly: true,
        lastUsedAt: later(1).toISOString(),
      },
      { name: "night", kind: "agent", agent: "night-loop-2", readOnly: false, lastUsedAt: null },
      { name: "laptop", kind: "person", lastPersonToken: true },
    ]);
  });

  it("an agent token speaks as its agent; another token for the same agent rotates it", () => {
    const db = createTestDatabase();
    const a = createToken(
      db,
      DEFAULT_PERSON,
      { kind: "agent", name: "a", agent: "night-loop-2" },
      NOW,
    );
    const b = createToken(
      db,
      DEFAULT_PERSON,
      { kind: "agent", name: "b", agent: "night-loop-2" },
      NOW,
    );
    const agent = { kind: "agent", id: "night-loop-2" };
    expect(authenticate(db, a.secret, NOW)).toMatchObject({ actor: agent, readOnly: false });
    expect(authenticate(db, b.secret, NOW).actor).toEqual(agent);
    const bad = { kind: "agent" as const, name: "c", agent: "Night Loop" };
    fails(() => createToken(db, DEFAULT_PERSON, bad, NOW), "validation_failed");
  });

  it("marks read-only person tokens", () => {
    const db = createTestDatabase();
    const t = createToken(db, DEFAULT_PERSON, { kind: "person", name: "r", readOnly: true }, NOW);
    expect(authenticate(db, t.secret, NOW).readOnly).toBe(true);
  });
});

describe("the last full person token", () => {
  const make = (
    db: ReturnType<typeof createTestDatabase>,
    input: { name: string; readOnly?: boolean; expiresInDays?: number },
  ) => createToken(db, DEFAULT_PERSON, { kind: "person", ...input }, NOW);

  it("cannot be revoked until another full person token exists", () => {
    const db = createTestDatabase();
    const only = make(db, { name: "laptop" });
    expect(only.lastPersonToken).toBe(true);
    expect(() => revokeToken(db, DEFAULT_PERSON, only.id, NOW)).toThrow(
      expect.objectContaining({
        code: "last_person_token",
        status: 409,
        message: expect.stringContaining('"laptop"'),
        hint: "Make another person token first, then revoke this one.",
      }),
    );
    const other = make(db, { name: "desktop" });
    expect(other.lastPersonToken).toBe(false);
    expect(listTokens(db, DEFAULT_PERSON, NOW).map((t) => t.lastPersonToken)).toEqual([
      false,
      false,
    ]);
    revokeToken(db, DEFAULT_PERSON, only.id, NOW);
    expect(listTokens(db, DEFAULT_PERSON, NOW)).toMatchObject([
      { name: "desktop", lastPersonToken: true },
    ]);
    fails(() => revokeToken(db, DEFAULT_PERSON, other.id, NOW), "last_person_token");
  });

  it("read-only, expired and agent tokens never count as the other one", () => {
    const db = createTestDatabase();
    const only = make(db, { name: "laptop" });
    make(db, { name: "phone", readOnly: true });
    make(db, { name: "short", expiresInDays: 1 });
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" }, NOW);
    fails(() => revokeToken(db, DEFAULT_PERSON, only.id, later(2)), "last_person_token");
  });

  it("read-only, agent and expired tokens can always be revoked", () => {
    const db = createTestDatabase();
    const ro = make(db, { name: "phone", readOnly: true });
    const agent = createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" }, NOW);
    const expired = make(db, { name: "short", expiresInDays: 1 });
    expect(ro.lastPersonToken).toBe(false);
    revokeToken(db, DEFAULT_PERSON, ro.id, NOW);
    revokeToken(db, DEFAULT_PERSON, agent.id, NOW);
    revokeToken(db, DEFAULT_PERSON, expired.id, later(2));
    expect(listTokens(db, DEFAULT_PERSON, later(2))).toEqual([]);
  });

  it("an unknown or already revoked token is still not_found", () => {
    const db = createTestDatabase();
    fails(() => revokeToken(db, DEFAULT_PERSON, 99, NOW), "not_found");
  });
});

describe("setup code", () => {
  it("trades once for the first person token while none exists", () => {
    const db = createTestDatabase();
    const code = issueSetupCode(db, NOW);
    expect(code).toEqual(expect.any(String));
    fails(() => exchangeSetupCode(db, { code: "wrong" }, NOW), "unauthorized");
    const first = exchangeSetupCode(db, { code: code as string }, NOW);
    expect(first).toMatchObject({ kind: "person", name: "First token", readOnly: false });
    expect(authenticate(db, first.secret, NOW).actor).toEqual(DEFAULT_PERSON);
    fails(() => exchangeSetupCode(db, { code: code as string }, NOW), "unauthorized");
  });

  it("is not issued while a person token exists, and a restart replaces the old code", () => {
    const db = createTestDatabase();
    const old = issueSetupCode(db, NOW) as string;
    const fresh = issueSetupCode(db, NOW) as string;
    fails(() => exchangeSetupCode(db, { code: old }, NOW), "unauthorized");
    createToken(db, DEFAULT_PERSON, { kind: "person", name: "made" }, NOW);
    fails(() => exchangeSetupCode(db, { code: fresh }, NOW), "unauthorized");
    expect(issueSetupCode(db, NOW)).toBeUndefined();
  });

  it("read-only person tokens alone do not stop the setup code", () => {
    const db = createTestDatabase();
    createToken(db, DEFAULT_PERSON, { kind: "person", name: "ro", readOnly: true }, NOW);
    const code = issueSetupCode(db, NOW);
    expect(code).toEqual(expect.any(String));
    const full = exchangeSetupCode(db, { code: code as string }, NOW);
    expect(full).toMatchObject({ kind: "person", readOnly: false, lastPersonToken: true });
    expect(issueSetupCode(db, NOW)).toBeUndefined();
  });

  it("an agent token alone does not stop the setup code", () => {
    const db = createTestDatabase();
    createToken(db, DEFAULT_PERSON, { kind: "agent", name: "a", agent: "loop" }, NOW);
    expect(issueSetupCode(db, NOW)).toEqual(expect.any(String));
  });
});
