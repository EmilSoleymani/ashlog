import { describe, expect, it } from "vitest";
import { DEFAULT_PERSON } from "./actors.ts";
import { authorize, BadTokenLimiter, isWriteMethod } from "./auth.ts";
import { createTestDatabase } from "./db/index.ts";
import { createToken, listTokens } from "./tokens.ts";

const fails = (fn: () => unknown, code: string) =>
  expect(fn).toThrow(expect.objectContaining({ code }));

describe("authorize", () => {
  it("needs a bearer token and returns its actor", () => {
    const db = createTestDatabase();
    const t = createToken(db, DEFAULT_PERSON, { kind: "person", name: "p" });
    expect(authorize(db, `Bearer ${t.secret}`, "POST").actor).toEqual(DEFAULT_PERSON);
    expect(authorize(db, `bearer ${t.secret}`, "GET").actor).toEqual(DEFAULT_PERSON);
    fails(() => authorize(db, undefined, "GET"), "unauthorized");
    fails(() => authorize(db, t.secret, "GET"), "unauthorized");
    fails(() => authorize(db, "Bearer ashlog_wrong", "GET"), "unauthorized");
  });

  it("refuses a read-only token on every write method", () => {
    const db = createTestDatabase();
    const t = createToken(db, DEFAULT_PERSON, { kind: "person", name: "r", readOnly: true });
    expect(authorize(db, `Bearer ${t.secret}`, "GET").readOnly).toBe(true);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      fails(() => authorize(db, `Bearer ${t.secret}`, method), "token_read_only");
    }
    expect(["GET", "head", "OPTIONS"].map(isWriteMethod)).toEqual([false, false, false]);
  });

  it("lets only persons manage tokens", () => {
    const db = createTestDatabase();
    const agent = { kind: "agent" as const, id: "night-loop-2" };
    fails(() => createToken(db, agent, { kind: "person", name: "x" }), "person_only");
    fails(() => listTokens(db, agent), "person_only");
  });
});

describe("BadTokenLimiter", () => {
  it("limits a client after max bad attempts, until the window ends", () => {
    const limiter = new BadTokenLimiter(3, 1000);
    for (let i = 0; i < 3; i++) {
      limiter.check("a", 0);
      limiter.fail("a", 0);
    }
    fails(() => limiter.check("a", 500), "rate_limited");
    limiter.check("b", 500);
    limiter.check("a", 1000);
  });
});
