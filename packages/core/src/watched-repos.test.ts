import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  AshlogError,
  addGitHubConnection,
  CI_STATUSES_ONLY_WARNING,
  ciCheckIgnored,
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
  github.addToken("ghp_classicacme", { login: "acme", expiresAt: null, repos: ["acme/site"] });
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
      reportCi: false,
      ciIgnore: [],
      ciWarning: CI_STATUSES_ONLY_WARNING,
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

describe("CI reporting", () => {
  it("is off by default and turns on and off with an update", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    expect(listWatchedRepos(db, person, "ASH")[0]?.reportCi).toBe(false);
    const on = updateWatchedRepo(db, person, "ASH", "octo/game", { reportCi: true });
    expect(on).toMatchObject({ reportCi: true, isDefault: true });
    expect(updateWatchedRepo(db, person, "ASH", "octo/game", { reportCi: false }).reportCi).toBe(
      false,
    );
  });

  it("sets the ignore list, trimmed and without repeats", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    const r = updateWatchedRepo(db, person, "ASH", "octo/game", {
      ciIgnore: [" codecov/* ", "lint", "lint"],
    });
    expect(r.ciIgnore).toEqual(["codecov/*", "lint"]);
    expect(r.reportCi).toBe(false);
    expect(updateWatchedRepo(db, person, "ASH", "octo/game", { ciIgnore: [] }).ciIgnore).toEqual(
      [],
    );
    expect(
      codeOf(() => updateWatchedRepo(db, person, "ASH", "octo/game", { ciIgnore: [" "] })),
    ).toBe("validation_failed");
    expect(
      codeOf(() =>
        updateWatchedRepo(db, person, "ASH", "octo/game", {
          ciIgnore: Array.from({ length: 51 }, (_, i) => `c${i}`),
        }),
      ),
    ).toBe("validation_failed");
    expect(codeOf(() => updateWatchedRepo(db, person, "ASH", "octo/game", {}))).toBe(
      "validation_failed",
    );
  });

  it("is on for one board per repo and names the first when a second asks", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    watchRepo(db, person, "GAME", { repo: "Octo/Game" });
    updateWatchedRepo(db, person, "ASH", "octo/game", { reportCi: true });
    let message = "";
    try {
      updateWatchedRepo(db, person, "GAME", "octo/game", { reportCi: true });
    } catch (err) {
      expect(err).toMatchObject({ code: "ci_reporting_taken" });
      message = (err as Error).message;
    }
    expect(message).toBe("Board ASH already reports CI failures for octo/game.");
    // Turning it on again where it is already on, and off elsewhere, are fine.
    expect(updateWatchedRepo(db, person, "ASH", "octo/game", { reportCi: true }).reportCi).toBe(
      true,
    );
    expect(updateWatchedRepo(db, person, "GAME", "octo/game", { reportCi: false }).reportCi).toBe(
      false,
    );
    updateWatchedRepo(db, person, "ASH", "octo/game", { reportCi: false });
    expect(updateWatchedRepo(db, person, "GAME", "octo/game", { reportCi: true }).reportCi).toBe(
      true,
    );
  });

  it("frees the repo for another board once the reporting board unwatches it", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    watchRepo(db, person, "GAME", { repo: "octo/game" });
    updateWatchedRepo(db, person, "ASH", "octo/game", { reportCi: true });
    unwatchRepo(db, person, "ASH", "octo/game");
    expect(updateWatchedRepo(db, person, "GAME", "octo/game", { reportCi: true }).reportCi).toBe(
      true,
    );
  });

  it("warns only when every connection reaching the repo is a fine-grained token", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "acme/site" });
    expect(listWatchedRepos(db, person, "ASH")[0]?.ciWarning).toBe(CI_STATUSES_ONLY_WARNING);
    const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
    await addGitHubConnection(db, ctx, person, { token: "ghp_classicacme" }, NOW);
    expect(listWatchedRepos(db, person, "ASH")[0]?.ciWarning).toBeNull();
  });

  it("lets agents read the setting but not change it", async () => {
    const db = await setup();
    watchRepo(db, person, "ASH", { repo: "octo/game" });
    expect(codeOf(() => updateWatchedRepo(db, agent, "ASH", "octo/game", { reportCi: true }))).toBe(
      "person_only",
    );
    expect(
      codeOf(() => updateWatchedRepo(db, agent, "ASH", "octo/game", { ciIgnore: ["lint"] })),
    ).toBe("person_only");
    expect(listWatchedRepos(db, agent, "ASH")[0]?.reportCi).toBe(false);
  });

  it("matches check names against the ignore list's globs", () => {
    const ignore = ["codecov/*", "lint", "e2e (?)", "a.b"];
    expect(ciCheckIgnored(ignore, "codecov/patch")).toBe(true);
    expect(ciCheckIgnored(ignore, "Codecov/project")).toBe(true);
    expect(ciCheckIgnored(ignore, "codecov")).toBe(false);
    expect(ciCheckIgnored(ignore, "lint")).toBe(true);
    expect(ciCheckIgnored(ignore, "lint-all")).toBe(false);
    expect(ciCheckIgnored(ignore, "e2e (1)")).toBe(true);
    expect(ciCheckIgnored(ignore, "e2e (12)")).toBe(false);
    expect(ciCheckIgnored(ignore, "axb")).toBe(false);
    expect(ciCheckIgnored([], "anything")).toBe(false);
  });
});
