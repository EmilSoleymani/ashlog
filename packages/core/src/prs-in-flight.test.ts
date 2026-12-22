import { describe, expect, it } from "vitest";
import { boards, watchedRepos } from "./db/schema.ts";
import {
  addPullRequestLink,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  getPullRequestsInFlight,
  removePullRequestLink,
  startRun,
  syncPullRequest,
} from "./index.ts";

const person = DEFAULT_PERSON;
const T0 = new Date("2027-01-01T00:00:00Z");

function pull(number: number, fields: Record<string, unknown> = {}, repo = "octo/game") {
  return {
    number,
    html_url: `https://github.com/${repo}/pull/${number}`,
    state: "open" as const,
    title: `Work ${number}`,
    body: "",
    head: { ref: `feature-${number}`, sha: `sha${number}` },
    user: { login: "octo" },
    created_at: "2027-01-01T00:00:00Z",
    ...fields,
  };
}

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  // Watches without a GitHub connection: only the pull requests matter here.
  db.insert(watchedRepos)
    .values({
      boardId: db.select().from(boards).get()?.id ?? 0,
      repo: "octo/game",
      isDefault: true,
      createdAt: T0.toISOString(),
    })
    .run();
  createIssue(db, person, "ASH", { type: "task", title: "One" }, T0);
  createIssue(db, person, "ASH", { type: "task", title: "Two" }, T0);
  const run = (name: string) => {
    createToken(db, person, { kind: "agent", name, agent: name });
    return startRun(
      db,
      { kind: "agent", id: name },
      { harness: "h", host: "c", sessionLink: `https://s/${name}` },
      T0,
    );
  };
  return { db, run };
}

describe("getPullRequestsInFlight", () => {
  it("is empty when no pull request is open on a watched repo", () => {
    const { db } = setup();
    syncPullRequest(
      db,
      "octo/game",
      pull(1, { state: "closed", merged_at: "2027-01-02T00:00:00Z" }),
    );
    expect(getPullRequestsInFlight(db)).toEqual({ groups: [], unlinked: [] });
  });

  it("groups linked pull requests by the agent's run, the rest by no agent, and lists unlinked ones apart", () => {
    const { db, run } = setup();
    const night = run("night-loop");
    const day = run("day-loop");
    syncPullRequest(
      db,
      "octo/game",
      pull(1, { title: "ASH-1 One", body: `Ashlog-Run: ${night.id}` }),
    );
    syncPullRequest(
      db,
      "octo/game",
      pull(2, { title: "ASH-2 Two", draft: true, body: `Ashlog-Run: ${day.id}` }),
    );
    syncPullRequest(db, "octo/game", pull(3, { title: "Stray", body: `Ashlog-Run: ${night.id}` }));
    syncPullRequest(db, "octo/game", pull(4, { title: "ASH-1 again" }));
    const flight = getPullRequestsInFlight(db);
    expect(flight.groups.map((g) => [g.agent, g.pullRequests.map((p) => p.number)])).toEqual([
      ["day-loop", [2]],
      ["night-loop", [1]],
      [null, [4]],
    ]);
    expect(flight.groups[0]?.pullRequests[0]).toMatchObject({
      state: "draft",
      repo: "octo/game",
      author: "octo",
      issues: [{ key: "ASH-2", title: "Two" }],
    });
    expect(flight.unlinked.map((p) => p.number)).toEqual([3]);
  });

  it("moves an unlinked pull request into its agent's group once it is linked by hand", () => {
    const { db, run } = setup();
    const night = run("night-loop");
    syncPullRequest(db, "octo/game", pull(5, { body: `Ashlog-Run: ${night.id}` }));
    expect(getPullRequestsInFlight(db).unlinked.map((p) => p.number)).toEqual([5]);
    addPullRequestLink(db, person, "ASH-1", { url: "https://github.com/octo/game/pull/5" }, T0);
    const flight = getPullRequestsInFlight(db);
    expect(flight.unlinked).toEqual([]);
    expect(flight.groups.map((g) => [g.agent, g.pullRequests.map((p) => p.number)])).toEqual([
      ["night-loop", [5]],
    ]);
    removePullRequestLink(db, person, "ASH-1", { url: "https://github.com/octo/game/pull/5" }, T0);
    expect(getPullRequestsInFlight(db).unlinked.map((p) => p.number)).toEqual([5]);
  });

  it("takes the agent of the run that linked it, over its trailer", () => {
    const { db, run } = setup();
    run("night-loop");
    const day = run("day-loop");
    syncPullRequest(db, "octo/game", pull(6, { title: "ASH-1" }));
    db.$client.prepare("UPDATE pull_request_links SET run_id = ?").run(day.id);
    expect(getPullRequestsInFlight(db).groups.map((g) => g.agent)).toEqual(["day-loop"]);
  });

  it("leaves out pull requests on repos no board watches, and merged or closed ones", () => {
    const { db } = setup();
    syncPullRequest(db, "octo/elsewhere", pull(1, {}, "octo/elsewhere"));
    syncPullRequest(db, "octo/game", pull(2, { title: "ASH-1", state: "closed" }));
    syncPullRequest(db, "octo/game", pull(3, { title: "ASH-1" }));
    expect(
      getPullRequestsInFlight(db).groups.map((g) => g.pullRequests.map((p) => p.number)),
    ).toEqual([[3]]);
  });

  it("matches the repo whatever its case", () => {
    const { db } = setup();
    syncPullRequest(db, "Octo/Game", pull(7, { title: "ASH-1" }, "Octo/Game"));
    expect(getPullRequestsInFlight(db).groups).toHaveLength(1);
  });
});
