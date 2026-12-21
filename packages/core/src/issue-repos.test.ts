import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { boards, watchedRepos } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  claimIssue,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  type Database,
  DEFAULT_PERSON,
  editIssue,
  firstColumnId,
  getIssue,
  getIssueDetail,
  listIssueActivity,
  startRun,
  unwatchRepo,
  updateWatchedRepo,
} from "./index.ts";

const person = DEFAULT_PERSON;
const t0 = new Date("2027-01-01T00:00:00Z");

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

/** Watches repos without a GitHub connection; the first is the default. */
function watch(db: Database, boardKey: string, ...repos: string[]) {
  const board = db.select().from(boards).where(eq(boards.key, boardKey)).get();
  repos.forEach((repo, i) => {
    db.insert(watchedRepos)
      .values({ boardId: board?.id ?? 0, repo, isDefault: i === 0, createdAt: t0.toISOString() })
      .run();
  });
}

/** ASH with an epic ASH-1, a story ASH-2 under it and a sub-issue ASH-3 under that. */
function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
  watch(db, "ASH", "octo/game", "octo/site", "octo/docs");
  createIssue(db, person, "ASH", { type: "epic", title: "Epic" }, t0);
  createIssue(db, person, "ASH", { type: "story", title: "Story", parent: "ASH-1" }, t0);
  createIssue(db, person, "ASH", { type: "task", title: "Sub", parent: "ASH-2" }, t0);
  return db;
}

const names = (db: Database, ref: string) => getIssue(db, ref).repos.map((r) => r.repo);

describe("issue repos", () => {
  it("falls back to the board's default repo, else none", () => {
    const db = setup();
    expect(getIssue(db, "ASH-3")).toMatchObject({
      repos: [{ repo: "octo/game", watched: true }],
      reposSource: "board_default",
    });
    createBoard(db, person, { key: "BARE", name: "Bare" }, t0);
    const bare = createIssue(db, person, "BARE", { type: "task", title: "x" }, t0);
    expect(bare).toMatchObject({ repos: [], reposSource: "none" });
  });

  it("follows the default repo when it changes", () => {
    const db = setup();
    updateWatchedRepo(db, person, "ASH", "octo/site", { default: true });
    expect(names(db, "ASH-3")).toEqual(["octo/site"]);
  });

  it("inherits the nearest ancestor's list, two levels down", () => {
    const db = setup();
    const epic = editIssue(db, person, "ASH-1", { repos: ["octo/site", "octo/docs"] }, t0);
    expect(epic).toMatchObject({ reposSource: "set" });
    expect(epic.repos.map((r) => r.repo)).toEqual(["octo/site", "octo/docs"]);
    expect(getIssue(db, "ASH-2").reposSource).toBe("inherited");
    expect(getIssue(db, "ASH-3")).toMatchObject({
      repos: [
        { repo: "octo/site", watched: true },
        { repo: "octo/docs", watched: true },
      ],
      reposSource: "inherited",
    });

    editIssue(db, person, "ASH-2", { repos: ["octo/game"] }, t0);
    expect(names(db, "ASH-3")).toEqual(["octo/game"]);
    expect(getIssue(db, "ASH-3").reposSource).toBe("inherited");

    editIssue(db, person, "ASH-3", { repos: ["octo/docs"] }, t0);
    expect(getIssue(db, "ASH-3")).toMatchObject({ reposSource: "set" });
    expect(names(db, "ASH-1")).toEqual(["octo/site", "octo/docs"]);
  });

  it("clears an issue's own list with [] so it inherits again", () => {
    const db = setup();
    editIssue(db, person, "ASH-1", { repos: ["octo/site"] }, t0);
    editIssue(db, person, "ASH-2", { repos: ["octo/docs"] }, t0);
    const cleared = editIssue(db, person, "ASH-2", { repos: [] }, t0);
    expect(cleared).toMatchObject({ reposSource: "inherited" });
    expect(cleared.repos.map((r) => r.repo)).toEqual(["octo/site"]);
  });

  it("only sets watched repos, matched ignoring case and spelled as watched", () => {
    const db = setup();
    expect(codeOf(() => editIssue(db, person, "ASH-2", { repos: ["octo/other"] }, t0))).toBe(
      "repo_not_watched",
    );
    expect(codeOf(() => editIssue(db, person, "ASH-2", { repos: ["not a repo"] }, t0))).toBe(
      "validation_failed",
    );
    const set = editIssue(db, person, "ASH-2", { repos: ["OCTO/Site", "octo/site"] }, t0);
    expect(set.repos).toEqual([{ repo: "octo/site", watched: true }]);
  });

  it("keeps an unwatched repo on the issue, marked unwatched, and lets it stay on later edits", () => {
    const db = setup();
    editIssue(db, person, "ASH-2", { repos: ["octo/site", "octo/docs"] }, t0);
    unwatchRepo(db, person, "ASH", "octo/docs");
    expect(getIssue(db, "ASH-3").repos).toEqual([
      { repo: "octo/site", watched: true },
      { repo: "octo/docs", watched: false },
    ]);
    const kept = editIssue(db, person, "ASH-2", { repos: ["octo/docs", "octo/game"] }, t0);
    expect(kept.repos).toEqual([
      { repo: "octo/docs", watched: false },
      { repo: "octo/game", watched: true },
    ]);
    editIssue(db, person, "ASH-2", { repos: ["octo/game"] }, t0);
    expect(codeOf(() => editIssue(db, person, "ASH-2", { repos: ["octo/docs"] }, t0))).toBe(
      "repo_not_watched",
    );
  });

  it("bumps the version and records the change only when the list changes", () => {
    const db = setup();
    const before = getIssue(db, "ASH-2").version;
    const set = editIssue(db, person, "ASH-2", { repos: ["octo/site"] }, t0);
    expect(set.version).toBe(before + 1);
    expect(editIssue(db, person, "ASH-2", { repos: ["octo/site"] }, t0).version).toBe(before + 1);
    const entries = listIssueActivity(db, "ASH-2").activity;
    expect(entries.filter((a) => a.changes.repos)).toEqual([
      expect.objectContaining({
        action: "issue.updated",
        changes: { repos: { from: [], to: ["octo/site"] } },
      }),
    ]);
  });

  it("refuses agents", () => {
    const db = setup();
    const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
    expect(codeOf(() => editIssue(db, agent, "ASH-2", { repos: ["octo/site"] }, t0))).toBe(
      "person_only",
    );
  });

  it("shows on the issue detail", () => {
    const db = setup();
    editIssue(db, person, "ASH-1", { repos: ["octo/docs"] }, t0);
    expect(getIssueDetail(db, "ASH-2")).toMatchObject({
      repos: [{ repo: "octo/docs", watched: true }],
      reposSource: "inherited",
    });
  });
});

describe("claims hand over the effective repos", () => {
  it("claim next carries the claimed issue's repos", () => {
    const db = setup();
    editIssue(db, person, "ASH-1", { repos: ["octo/site", "octo/docs"] }, t0);
    const todo = firstColumnId(db, "ASH", "todo");
    editIssue(db, person, "ASH-3", { columnId: todo, readiness: "ready_for_agent" }, t0);
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    const run = startRun(
      db,
      { kind: "agent", id: "night-loop" },
      { harness: "x", host: "y", sessionLink: "https://s/1" },
      t0,
    );
    const out = claimNext(
      db,
      { kind: "agent", id: "night-loop", runId: run.id },
      { boards: ["ASH"] },
      t0,
    );
    expect(out.issue).toMatchObject({
      key: "ASH-3",
      repos: [
        { repo: "octo/site", watched: true },
        { repo: "octo/docs", watched: true },
      ],
      reposSource: "inherited",
    });
  });

  it("claim issue carries them too", () => {
    const db = setup();
    expect(claimIssue(db, person, "ASH-2", t0)).toMatchObject({
      repos: [{ repo: "octo/game", watched: true }],
      reposSource: "board_default",
    });
  });
});
