import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  AshlogError,
  addGitHubConnection,
  createBoard,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  listWatchedRepos,
  reachableRepos,
  removeGitHubConnection,
  unwatchRepo,
  updateWatchedRepo,
  watchRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
const NOW = new Date("2027-01-01T00:00:00Z");

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
  for (const r of ["octo/game", "octo/ashlog", "acme/site"]) github.addRepo(r);
  const expiresAt = new Date(NOW.getTime() + 60 * 24 * 60 * 60 * 1000);
  github.addToken("github_pat_11AAocto", {
    login: "octo",
    expiresAt,
    repos: ["octo/game", "octo/ashlog"],
  });
  github.addToken("github_pat_11AAacme", {
    login: "acme",
    expiresAt,
    repos: ["acme/site", "octo/game"],
  });
});
afterAll(() => github.close());

async function setup() {
  const db = createTestDatabase();
  const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
  await addGitHubConnection(db, ctx, person, { token: "github_pat_11AAocto" }, NOW);
  await addGitHubConnection(db, ctx, person, { token: "github_pat_11AAacme" }, NOW);
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createBoard(db, person, { key: "GAME", name: "Game" });
  return db;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

const summary = (db: Awaited<ReturnType<typeof setup>>, key = "ASH") =>
  listWatchedRepos(db, person, key).map((r) => `${r.repo}${r.isDefault ? "*" : ""}`);

describe("watched repos", () => {
  it("lists the repos every connection reaches, once each", async () => {
    const db = await setup();
    expect(reachableRepos(db)).toEqual(["acme/site", "octo/ashlog", "octo/game"]);
  });

  it("makes the first watched repo the default, and a later one only when asked", async () => {
    const db = await setup();
    expect(watchRepo(db, person, "ASH", { repo: "octo/game" }, NOW)).toEqual({
      repo: "octo/game",
      isDefault: true,
      createdAt: NOW.toISOString(),
    });
    watchRepo(db, person, "ASH", { repo: "octo/ashlog" });
    expect(summary(db)).toEqual(["octo/game*", "octo/ashlog"]);
    expect(watchRepo(db, person, "ASH", { repo: "acme/site", default: true }).isDefault).toBe(true);
    expect(summary(db)).toEqual(["octo/game", "octo/ashlog", "acme/site*"]);
  });

  it("spells the repo as the connection does", async () => {
    const db = await setup();
    expect(watchRepo(db, person, "ASH", { repo: "Octo/Game" }).repo).toBe("octo/game");
    expect(codeOf(() => watchRepo(db, person, "ASH", { repo: "OCTO/game" }))).toBe("conflict");
  });

  it("refuses a repo no connection reaches, and a malformed name", async () => {
    const db = await setup();
    expect(codeOf(() => watchRepo(db, person, "ASH", { repo: "octo/secret" }))).toBe(
      "repo_not_reachable",
    );
    expect(codeOf(() => watchRepo(db, person, "ASH", { repo: "game" }))).toBe("validation_failed");
    expect(codeOf(() => watchRepo(db, person, "NOPE", { repo: "octo/game" }))).toBe("not_found");
  });

  it("lets two boards watch the same repo, each with its own default", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    watchRepo(db, person, "GAME", { repo: "acme/site" });
    watchRepo(db, person, "GAME", { repo: "octo/game", default: true });
    expect(summary(db, "ASH")).toEqual(["octo/game*"]);
    expect(summary(db, "GAME")).toEqual(["acme/site", "octo/game*"]);
  });

  it("moves the default with an update, keeping exactly one", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    watchRepo(db, person, "ASH", { repo: "octo/ashlog" });
    expect(updateWatchedRepo(db, person, "ASH", "OCTO/ashlog", { default: true }).isDefault).toBe(
      true,
    );
    expect(summary(db)).toEqual(["octo/game", "octo/ashlog*"]);
    expect(
      codeOf(() => updateWatchedRepo(db, person, "ASH", "octo/game", { default: false } as never)),
    ).toBe("validation_failed");
    expect(codeOf(() => updateWatchedRepo(db, person, "ASH", "acme/site", { default: true }))).toBe(
      "not_found",
    );
  });

  it("hands the default to the oldest repo left when the default is unwatched", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    watchRepo(db, person, "ASH", { repo: "octo/ashlog" });
    watchRepo(db, person, "ASH", { repo: "acme/site" });
    unwatchRepo(db, person, "ASH", "octo/game");
    expect(summary(db)).toEqual(["octo/ashlog*", "acme/site"]);
    unwatchRepo(db, person, "ASH", "acme/site");
    unwatchRepo(db, person, "ASH", "octo/ashlog");
    expect(summary(db)).toEqual([]);
    expect(codeOf(() => unwatchRepo(db, person, "ASH", "octo/game"))).toBe("not_found");
  });

  it("keeps watching a repo after its connection is removed", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/ashlog" });
    removeGitHubConnection(db, person, 1);
    expect(summary(db)).toEqual(["octo/ashlog*"]);
    expect(codeOf(() => watchRepo(db, person, "ASH", { repo: "octo/game" }))).toBeUndefined();
  });

  it("lets agents read but not change watched repos", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    expect(listWatchedRepos(db, agent, "ASH")).toHaveLength(1);
    expect(codeOf(() => watchRepo(db, agent, "ASH", { repo: "octo/ashlog" }))).toBe("person_only");
    expect(codeOf(() => updateWatchedRepo(db, agent, "ASH", "octo/game", { default: true }))).toBe(
      "person_only",
    );
    expect(codeOf(() => unwatchRepo(db, agent, "ASH", "octo/game"))).toBe("person_only");
  });
});
