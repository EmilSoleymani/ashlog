import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { githubConnections } from "./db/schema.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  AshlogError,
  addGitHubConnection,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  type GitHubConnectionContext,
  listGitHubConnections,
  removeGitHubConnection,
  replaceGitHubConnectionToken,
  SECRET_MASK,
} from "./index.ts";

const person = DEFAULT_PERSON;
const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
const NOW = new Date("2027-01-01T00:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);
const FINE = "github_pat_11AAreadonly";
const CLASSIC = "ghp_classic0123456789";

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
  github.addRepo("octo/game");
  github.addRepo("octo/ashlog");
  github.addToken(FINE, {
    login: "octo",
    expiresAt: days(60),
    repos: ["octo/game", "octo/ashlog"],
  });
  github.addToken(CLASSIC, { login: "octo", repos: ["octo/game"], permissions: { push: true } });
  github.addToken("github_pat_11AAwrites", {
    login: "octo",
    expiresAt: days(60),
    repos: ["octo/game", "octo/ashlog"],
    permissions: { push: true },
  });
  github.addToken("github_pat_11AAforever", { login: "octo", repos: ["octo/game"] });
  github.addToken("github_pat_11AAsoon", { login: "octo", expiresAt: days(3), repos: [] });
  github.addToken("ghp_expiring", { login: "other", expiresAt: days(6.5), repos: [] });
});
afterAll(() => github.close());

function setup(env: Record<string, string> = {}) {
  const db = createTestDatabase();
  const ctx: GitHubConnectionContext = { box: ephemeralSecretBox(), env, apiUrl: github.url };
  return { db, ctx };
}

async function codeOf(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

describe("GitHub token connections", () => {
  it("adds a fine-grained token with what GitHub says about it, and never shows the token", async () => {
    const { db, ctx } = setup();
    const added = await addGitHubConnection(db, ctx, person, { token: FINE }, NOW);
    expect(added).toMatchObject({
      kind: "token",
      account: "octo",
      tokenType: "fine_grained",
      token: SECRET_MASK,
      expiresAt: days(60)
        .toISOString()
        .replace(/\.\d+Z$/, ".000Z"),
      repos: ["octo/game", "octo/ashlog"],
      warnings: [],
    });
    expect(JSON.stringify(listGitHubConnections(db, person, NOW))).not.toContain(FINE);
    const row = db.select().from(githubConnections).get();
    expect(row?.tokenBox).not.toContain(FINE);
    expect(ctx.box.open(row?.tokenBox ?? "")).toBe(FINE);
    expect(github.requests.at(-1)?.authorization).toBe(`Bearer ${FINE}`);
  });

  it("stores an env reference instead of the token, and shows the reference", async () => {
    const { db, ctx } = setup({ ASHLOG_SECRET_GH: FINE });
    const added = await addGitHubConnection(
      db,
      ctx,
      person,
      { token: "env:ASHLOG_SECRET_GH" },
      NOW,
    );
    expect(added.token).toBe("env:ASHLOG_SECRET_GH");
    expect(db.select().from(githubConnections).get()).toMatchObject({
      tokenBox: null,
      tokenEnv: "ASHLOG_SECRET_GH",
    });
    expect(
      await codeOf(() => addGitHubConnection(db, ctx, person, { token: "env:ASHLOG_SECRET_NO" })),
    ).toBe("secret_env_missing");
    expect(await codeOf(() => addGitHubConnection(db, ctx, person, { token: "env:HOME" }))).toBe(
      "secret_env_invalid",
    );
  });

  it("refuses fine-grained tokens that can write or never expire, and tokens GitHub refuses", async () => {
    const { db, ctx } = setup();
    const add = (token: string) => addGitHubConnection(db, ctx, person, { token }, NOW);
    await expect(add("github_pat_11AAwrites")).rejects.toThrow(
      "This token can write to octo/game, octo/ashlog",
    );
    await expect(add("github_pat_11AAforever")).rejects.toThrow("must have an expiry date");
    await expect(add("github_pat_11AAunknown")).rejects.toThrow("GitHub refused this token");
    await expect(add("not-a-token")).rejects.toThrow("not a GitHub personal access token");
    for (const token of ["github_pat_11AAwrites", "github_pat_11AAforever", "not-a-token"]) {
      expect(await codeOf(() => add(token))).toBe("github_token_refused");
    }
    expect(listGitHubConnections(db, person)).toEqual([]);
  });

  it("accepts a classic token with the red banner, plus a warning when it never expires", async () => {
    const { db, ctx } = setup();
    const added = await addGitHubConnection(db, ctx, person, { token: CLASSIC }, NOW);
    expect(added.tokenType).toBe("classic");
    expect(added.expiresAt).toBeNull();
    expect(added.warnings.map((w) => [w.code, w.severity])).toEqual([
      ["classic_token", "danger"],
      ["never_expires", "warning"],
    ]);
  });

  it("warns from 7 days before a token expires, and once it has", async () => {
    const { db, ctx } = setup();
    const soon = await addGitHubConnection(db, ctx, person, { token: "github_pat_11AAsoon" }, NOW);
    expect(soon.warnings).toEqual([
      expect.objectContaining({ code: "expires_soon", message: expect.stringContaining("3 days") }),
    ]);
    const classic = await addGitHubConnection(db, ctx, person, { token: "ghp_expiring" }, NOW);
    expect(classic.warnings.map((w) => w.code)).toEqual(["classic_token", "expires_soon"]);
    const fine = await addGitHubConnection(db, ctx, person, { token: FINE }, NOW);
    expect(listGitHubConnections(db, person, days(54)).map((c) => c.warnings.length)).toEqual([
      1, 2, 1,
    ]);
    expect(listGitHubConnections(db, person, days(61)).at(-1)?.warnings[0]?.code).toBe("expired");
    expect(fine.warnings).toEqual([]);
  });

  it("replaces a token, refreshing what GitHub says, and removes a connection", async () => {
    const { db, ctx } = setup();
    const classic = await addGitHubConnection(db, ctx, person, { token: CLASSIC }, NOW);
    const replaced = await replaceGitHubConnectionToken(db, ctx, person, classic.id, {
      token: FINE,
    });
    expect(replaced).toMatchObject({ id: classic.id, tokenType: "fine_grained", warnings: [] });
    expect(replaced.repos).toEqual(["octo/game", "octo/ashlog"]);
    // A refused replacement keeps the old token.
    await expect(
      replaceGitHubConnectionToken(db, ctx, person, classic.id, { token: "github_pat_11AAwrites" }),
    ).rejects.toThrow("can write");
    expect(listGitHubConnections(db, person)[0]?.tokenType).toBe("fine_grained");
    removeGitHubConnection(db, person, classic.id);
    expect(listGitHubConnections(db, person)).toEqual([]);
    expect(await codeOf(() => removeGitHubConnection(db, person, classic.id))).toBe("not_found");
  });

  it("is for people only", async () => {
    const { db, ctx } = setup();
    const { id } = await addGitHubConnection(db, ctx, person, { token: FINE }, NOW);
    expect(await codeOf(() => listGitHubConnections(db, agent))).toBe("person_only");
    expect(await codeOf(() => addGitHubConnection(db, ctx, agent, { token: FINE }))).toBe(
      "person_only",
    );
    expect(
      await codeOf(() => replaceGitHubConnectionToken(db, ctx, agent, id, { token: FINE })),
    ).toBe("person_only");
    expect(await codeOf(() => removeGitHubConnection(db, agent, id))).toBe("person_only");
  });
});
