import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  addGitHubConnection,
  archiveIssue,
  claimIssue,
  claimNext,
  createBoard,
  createIssue,
  createPullRequestPoller,
  createTestDatabase,
  createToken,
  type Database,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  firstColumnId,
  getBoardView,
  getIssue,
  handBack,
  listIssueRows,
  listIssues,
  moveIssue,
  onLiveEvent,
  REWORK_PAGE_SIZE,
  releaseIssue,
  removePullRequestLink,
  reworkIssues,
  searchIssues,
  startRun,
  updateIssue,
  watchRepo,
} from "./index.ts";
import { standingChangeRequests } from "./rework.ts";

const person = DEFAULT_PERSON;
const T0 = new Date("2027-01-01T00:00:00Z");
const MINUTE = 60_000;
const RUN = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
});
afterAll(() => github.close());

let nextRepo = 1;

/**
 * Board ASH with `count` Ready for agent issues in Todo (ASH-1 ranks highest),
 * watching a repo of its own. The clock moves a minute with every step.
 */
async function setup(count = 1) {
  const repo = `octo/rework${nextRepo++}`;
  github.addRepo(repo);
  github.addToken("ghp_rework", { login: "octo", expiresAt: null, repos: [repo] });
  const db = createTestDatabase();
  /** Pull requests whose reviews GitHub fails to answer for. */
  const broken = new Set<number>();
  const ctx = {
    box: ephemeralSecretBox(),
    apiUrl: github.url,
    fetch: (async (url, init) =>
      [...broken].some((n) => String(url).includes(`/pulls/${n}/reviews`))
        ? new Response("boom", { status: 500 })
        : fetch(url, init)) as typeof fetch,
  };
  await addGitHubConnection(db, ctx, person, { token: "ghp_rework" }, T0);
  createBoard(db, person, { key: "ASH", name: "Ashlog" }, T0);
  watchRepo(db, person, "ASH", { repo }, T0);
  createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
  const columnId = firstColumnId(db, "ASH", "todo");
  for (let i = 1; i <= count; i++) {
    createIssue(db, person, "ASH", { type: "task", title: `Issue ${i}`, columnId }, T0);
    updateIssue(db, person, `ASH-${i}`, { readiness: "ready_for_agent" }, T0);
  }
  let now = T0.getTime();
  const step = () => {
    now += MINUTE;
    return new Date(now);
  };
  const poller = createPullRequestPoller(db, ctx, { clock: () => new Date(now) });
  const url = (number: number) => `https://github.com/${repo}/pull/${number}`;
  const run = (): Actor => ({
    kind: "agent",
    id: "night-loop",
    runId: startRun(db, { kind: "agent", id: "night-loop" }, RUN, new Date(now)).id,
  });
  const next = (actor = run(), input: Partial<Parameters<typeof claimNext>[2]> = {}) =>
    claimNext(db, actor, { boards: ["ASH"], ...input }, step());
  const done = (actor: Actor, ...numbers: number[]) =>
    handBack(
      db,
      actor,
      { outcome: "done", summary: "Done.", pullRequests: numbers.map(url) },
      step(),
    );
  const pull = (number: number, title: string, fields: Record<string, unknown> = {}) =>
    github.addPull(repo, { number, title, head: { ref: "x", sha: `sha${number}` }, ...fields });
  return {
    db,
    repo,
    broken,
    url,
    run,
    next,
    done,
    pull,
    step,
    pass: () => {
      step();
      return poller.poll();
    },
    /** A review submitted now, with GitHub's whole-second time. */
    review: (number: number, state: string, body = "", login = "rev") =>
      github.addReview(repo, number, {
        state,
        body,
        user: { login },
        html_url: `${url(number)}#${state}-${login}`,
        submitted_at: step().toISOString().replace(".000Z", "Z"),
      }),
    reworks: (ref = "ASH-1") => getIssue(db, ref).needsRework,
    reviewRequests: () =>
      github.requests.filter(
        (r) => r.path.startsWith(`/repos/${repo}/pulls/`) && r.path.includes("/reviews"),
      ),
  };
}

describe("the change requests that stand", () => {
  const review = (state: string, login: string | null, at: string) => ({
    state,
    user: login === null ? null : { login },
    body: null,
    html_url: `https://x/${at}`,
    submitted_at: `2027-01-01T00:0${at}:00Z`,
  });
  const standing = (...reviews: Parameters<typeof standingChangeRequests>[0]) =>
    standingChangeRequests(reviews).map((r) => r.url.slice(-1));

  it("keeps one through later comments and other people's approvals", () => {
    expect(
      standing(
        review("CHANGES_REQUESTED", "ann", "1"),
        review("COMMENTED", "ann", "2"),
        review("APPROVED", "bob", "3"),
      ),
    ).toEqual(["1"]);
  });

  it("drops it once the same reviewer approves or it is dismissed, until they ask again", () => {
    const first = review("CHANGES_REQUESTED", "ann", "1");
    expect(standing(first, review("APPROVED", "ann", "2"))).toEqual([]);
    expect(standing(review("DISMISSED", "ann", "1"))).toEqual([]);
    expect(
      standing(first, review("APPROVED", "ann", "2"), review("CHANGES_REQUESTED", "ann", "3")),
    ).toEqual(["3"]);
  });

  it("never mixes up deleted accounts, and skips a pending review", () => {
    expect(standing(review("CHANGES_REQUESTED", null, "1"), review("APPROVED", null, "2"))).toEqual(
      ["1"],
    );
    expect(
      standing({ state: "CHANGES_REQUESTED", user: { login: "ann" }, html_url: "https://x/1" }),
    ).toEqual([]);
  });
});

describe("needs rework", () => {
  it("follows the latest changes-requested review against the last done hand-back", async () => {
    const { db, run, next, done, pull, pass, review, reworks } = await setup();
    const first = run();
    next(first);
    pull(1, "ASH-1");
    done(first, 1);
    await pass();
    expect(reworks()).toBe(false);

    review(1, "COMMENTED");
    await pass();
    expect(reworks()).toBe(false);
    review(1, "CHANGES_REQUESTED", "Handle the empty list.");
    expect(await pass()).toMatchObject({ reviewsChanged: 1, failed: [] });
    expect(getIssue(db, "ASH-1")).toMatchObject({ needsRework: true, statusCategory: "in_review" });

    // GitHub keeps the review at changes requested; a newer done hand-back clears it.
    const second = run();
    next(second);
    expect(reworks()).toBe(true);
    done(second, 1);
    await pass();
    expect(reworks()).toBe(false);
    review(1, "CHANGES_REQUESTED", "Still wrong.");
    await pass();
    expect(reworks()).toBe(true);
  });

  it("counts any open or draft linked pull request, and none that is closed or unlinked", async () => {
    const { db, url, pull, pass, review, reworks } = await setup();
    pull(1, "ASH-1");
    pull(2, "ASH-1", { draft: true });
    review(2, "CHANGES_REQUESTED");
    await pass();
    // Never handed back done, so any change request counts.
    expect(reworks()).toBe(true);

    pull(2, "ASH-1", { state: "closed" });
    await pass();
    expect(reworks()).toBe(false);
    pull(2, "ASH-1");
    await pass();
    expect(reworks()).toBe(true);
    removePullRequestLink(db, person, "ASH-1", { url: url(2) });
    expect(reworks()).toBe(false);
  });

  it("clears when the reviewer approves", async () => {
    const { pull, pass, review, reworks } = await setup();
    pull(1, "ASH-1");
    review(1, "CHANGES_REQUESTED");
    await pass();
    expect(reworks()).toBe(true);
    review(1, "APPROVED");
    await pass();
    expect(reworks()).toBe(false);
  });

  it("filters the issue list, the list view and search", async () => {
    const { db, pull, pass, review } = await setup(2);
    pull(1, "ASH-2");
    review(1, "CHANGES_REQUESTED");
    await pass();
    for (const [needsRework, key] of [
      [true, "ASH-2"],
      ["false", "ASH-1"],
    ] as const) {
      const expected = [{ key }];
      expect(listIssues(db, "ASH", { needsRework }).issues).toMatchObject(expected);
      expect(listIssueRows(db, "ASH", { needsRework }).rows).toMatchObject(expected);
      expect(searchIssues(db, { q: "issue", needsRework }).issues).toMatchObject(expected);
    }
    expect(listIssues(db, "ASH").issues).toHaveLength(2);
    expect(listIssueRows(db, "ASH").rows).toHaveLength(2);
  });
});

describe("polling reviews", () => {
  it("reads open linked pull requests with ETags, and stops once they close", async () => {
    const { pull, pass, reviewRequests } = await setup();
    pull(1, "ASH-1");
    pull(2, "No key");
    await pass();
    expect(reviewRequests()).toHaveLength(1);
    expect(await pass()).toMatchObject({ reviewsChanged: 0 });
    expect(reviewRequests()).toHaveLength(2);
    expect(reviewRequests()[1]?.ifNoneMatch).toBeTruthy();
    pull(1, "ASH-1", { state: "closed" });
    await pass();
    await pass();
    expect(reviewRequests()).toHaveLength(2);
    // Its held answer was dropped, so a reopened one is read afresh.
    pull(1, "ASH-1");
    await pass();
    expect(reviewRequests()[2]?.ifNoneMatch).toBeUndefined();
  });

  it("reads every page of reviews", async () => {
    const { pull, pass, review, reworks } = await setup();
    pull(1, "ASH-1");
    for (let i = 0; i < 100; i++) review(1, "COMMENTED");
    review(1, "CHANGES_REQUESTED");
    await pass();
    expect(reworks()).toBe(true);
  });

  it("goes on when one pull request's reviews can't be read, keeping what it knew", async () => {
    const { repo, broken, pull, pass, review, reworks } = await setup(2);
    pull(1, "ASH-1");
    pull(2, "ASH-2");
    review(1, "CHANGES_REQUESTED");
    await pass();
    broken.add(1);
    review(2, "CHANGES_REQUESTED");
    const result = await pass();
    expect(result.failed.map((f) => f.list)).toEqual([`${repo}#1 reviews`]);
    expect([reworks("ASH-1"), reworks("ASH-2")]).toEqual([true, true]);
  });

  it("stretches the wait when GitHub asks for a longer poll interval", async () => {
    const { pull, pass, reviewRequests } = await setup();
    pull(1, "ASH-1");
    github.headers["x-poll-interval"] = "180";
    try {
      await pass();
    } finally {
      delete github.headers["x-poll-interval"];
    }
    await pass();
    await pass();
    expect(reviewRequests()).toHaveLength(1);
    await pass();
    expect(reviewRequests()).toHaveLength(2);
  });

  it("announces the linked issue live only when the change requests change", async () => {
    const { db, pull, pass, review } = await setup();
    pull(1, "ASH-1");
    await pass();
    await Promise.resolve();
    const events: unknown[] = [];
    onLiveEvent(db, (event) => events.push(event));
    review(1, "COMMENTED");
    await pass();
    expect(events).toEqual([]);
    review(1, "CHANGES_REQUESTED");
    await pass();
    expect(events).toEqual([{ event: "issue.changed", boardKey: "ASH", issueKey: "ASH-1" }]);
  });
});

describe("claim next with rework", () => {
  /** ASH-<n> handed back done with its own pull request, then sent changes. */
  async function reworked(s: Awaited<ReturnType<typeof setup>>, ...numbers: number[]) {
    for (const n of numbers) {
      const actor = s.run();
      expect(s.next(actor).issue?.key).toBe(`ASH-${n}`);
      s.pull(n, `ASH-${n}`);
      s.done(actor, n);
      s.review(n, "CHANGES_REQUESTED", `Fix ${n}.`);
    }
    await s.pass();
  }

  it("hands out rework before fresh issues with its pull requests and reviews", async () => {
    const s = await setup(2);
    await reworked(s, 1);
    s.review(1, "CHANGES_REQUESTED", "And add a test.", "ann");
    await s.pass();
    // The fresh issue ranks above the rework.
    s.db.run("update issues set rank = 'zz' where number = 2");

    const actor = s.run();
    const out = s.next(actor);
    expect(out).toMatchObject({
      code: "claimed",
      issue: {
        key: "ASH-1",
        statusCategory: "in_progress",
        claim: { kind: "agent", runId: actor.runId },
        pullRequests: [s.url(1)],
        linkedPullRequests: [{ number: 1, state: "open" }],
      },
      reviews: [
        { pullRequest: s.url(1), author: "rev", body: "Fix 1." },
        { pullRequest: s.url(1), author: "ann", body: "And add a test." },
      ],
    });
    expect(out.message).toContain("rework");
    const fresh = s.next();
    expect(fresh).toMatchObject({ issue: { key: "ASH-2" }, reviews: [] });
    expect(fresh.message).not.toContain("rework");
    expect(s.next().code).toBe("nothing_pickable");
  });

  it("returns only the reviews since the last done hand-back", async () => {
    const s = await setup();
    await reworked(s, 1);
    const actor = s.run();
    s.next(actor);
    s.done(actor, 1);
    s.review(1, "CHANGES_REQUESTED", "One more thing.");
    await s.pass();
    expect(s.next().reviews.map((r) => r.body)).toEqual(["One more thing."]);
  });

  it("orders rework by rank, and before tier order", async () => {
    const s = await setup(3);
    await reworked(s, 1, 2);
    s.db.run("update issues set rank = 'z' where number = 2");
    updateIssue(s.db, person, "ASH-1", { modelTier: "light" }, T0);
    updateIssue(s.db, person, "ASH-2", { modelTier: "light" }, T0);
    updateIssue(s.db, person, "ASH-3", { modelTier: "frontier" }, T0);
    const input = { modelTiers: ["frontier", "light"] as ("frontier" | "light")[] };
    // Tiers still filter rework: a run never gets a tier it did not ask for.
    expect(s.next(s.run(), { modelTiers: ["standard"] }).code).toBe("nothing_pickable");
    expect(s.next(s.run(), input).issue?.key).toBe("ASH-2");
    expect(s.next(s.run(), input).issue?.key).toBe("ASH-1");
    expect(s.next(s.run(), input).issue?.key).toBe("ASH-3");
  });

  it("leaves an In review issue alone until it needs rework, or when a person has it", async () => {
    const s = await setup();
    const actor = s.run();
    s.next(actor);
    s.pull(1, "ASH-1");
    s.done(actor, 1);
    await s.pass();
    expect(s.next().code).toBe("nothing_pickable");
    s.review(1, "CHANGES_REQUESTED");
    await s.pass();
    updateIssue(s.db, person, "ASH-1", { readiness: "ready_for_human" }, T0);
    expect(s.next().code).toBe("nothing_pickable");
    updateIssue(s.db, person, "ASH-1", { readiness: "ready_for_agent" }, T0);
    claimIssue(s.db, person, "ASH-1", T0);
    moveIssue(
      s.db,
      person,
      "ASH-1",
      { columnId: firstColumnId(s.db, "ASH", "in_review") },
      s.step(),
    );
    expect(s.next().code).toBe("nothing_pickable");
    releaseIssue(s.db, person, "ASH-1", s.step());
    expect(s.next().issue?.key).toBe("ASH-1");
  });

  it("does not count rework as a send-back, but giving up on it is one", async () => {
    const s = await setup(2);
    await reworked(s, 1);
    // Two rounds of rework in a row: a send-back each would drop it to Needs triage.
    for (let round = 0; round < 2; round++) {
      const actor = s.run();
      expect(s.next(actor).issue).toMatchObject({ key: "ASH-1", readiness: "ready_for_agent" });
      expect(sendBacks(s.db)).toBe(0);
      s.done(actor, 1);
      s.review(1, "CHANGES_REQUESTED", `Round ${round}`);
      await s.pass();
    }
    const actor = s.run();
    s.next(actor);
    handBack(s.db, actor, { outcome: "gave_up", summary: "Stuck." }, s.step());
    expect(sendBacks(s.db)).toBe(1);
    expect(getIssue(s.db, "ASH-1")).toMatchObject({ statusCategory: "todo", needsRework: true });
    // Back in Todo it is still rework, so it still comes before the fresh issue.
    s.db.run("update issues set rank = 'zz' where number = 2");
    expect(s.next()).toMatchObject({ issue: { key: "ASH-1" }, reviews: [{ body: "Round 1" }] });
  });
});

const sendBacks = (db: ReturnType<typeof createTestDatabase>) =>
  db.get<{ n: number }>("select send_backs as n from issues where number = 1")?.n;

describe("the review decision", () => {
  const decision = (db: Database) => getIssue(db, "ASH-1").linkedPullRequests[0]?.reviewDecision;

  it("is changes requested while any request stands, else approved once someone approved", async () => {
    const { db, pull, pass, review } = await setup();
    pull(1, "ASH-1");
    review(1, "COMMENTED");
    await pass();
    expect(decision(db)).toBeNull();
    review(1, "APPROVED", "", "ann");
    expect(await pass()).toMatchObject({ reviewsChanged: 1 });
    expect(decision(db)).toBe("approved");
    review(1, "CHANGES_REQUESTED", "", "bob");
    await pass();
    expect(decision(db)).toBe("changes_requested");
    review(1, "DISMISSED", "", "bob");
    await pass();
    expect(decision(db)).toBe("approved");
    review(1, "DISMISSED", "", "ann");
    await pass();
    expect(decision(db)).toBeNull();
  });
});

describe("the agent behind a pull request", () => {
  const agent = (db: Database) => getIssue(db, "ASH-1").linkedPullRequests[0]?.agent;

  it("comes from the trailer's run, and rather from the run that handed it back", async () => {
    const { db, run, next, done, pull, pass } = await setup();
    createToken(db, person, { kind: "agent", name: "day", agent: "day-loop" });
    const other = startRun(db, { kind: "agent", id: "day-loop" }, RUN, T0);
    pull(1, "ASH-1");
    await pass();
    expect(agent(db)).toBeNull();
    pull(1, "ASH-1", { body: `Fix.\n\nAshlog-Run: ${other.id}`, updated_at: "2027-01-02" });
    await pass();
    expect(agent(db)).toBe("day-loop");
    const actor = run();
    next(actor);
    done(actor, 1);
    expect(agent(db)).toBe("night-loop");
  });
});

describe("the needs rework view", () => {
  it("lists issues across boards by rank with the reviews since the last done hand-back", async () => {
    const s = await setup(2);
    createBoard(s.db, person, { key: "OPS", name: "Ops" }, T0);
    watchRepo(s.db, person, "OPS", { repo: s.repo }, T0);
    createIssue(s.db, person, "OPS", { type: "bug", title: "Deploy" }, T0);
    s.db.run("update issues set rank = 'zz' where title = 'Deploy'");
    expect(reworkIssues(s.db)).toEqual({ issues: [], total: 0, nextCursor: null });

    const actor = s.run();
    s.next(actor);
    s.pull(1, "ASH-1");
    s.pull(2, "OPS-1");
    s.pull(3, "ASH-2");
    s.review(1, "CHANGES_REQUESTED", "Old.");
    s.done(actor, 1);
    s.review(1, "CHANGES_REQUESTED", "Handle the empty list.");
    s.review(2, "CHANGES_REQUESTED", "Wrong region.");
    s.review(3, "APPROVED");
    await s.pass();
    const page = reworkIssues(s.db);
    expect(page).toMatchObject({
      total: 2,
      nextCursor: null,
      issues: [
        { key: "OPS-1", boardKey: "OPS", claim: null, reviews: [{ body: "Wrong region." }] },
        {
          key: "ASH-1",
          status: "In review",
          linkedPullRequests: [{ number: 1, agent: "night-loop" }],
          reviews: [{ pullRequest: s.url(1), body: "Handle the empty list." }],
        },
      ],
    });
    // The card and the row say it too.
    const cards = getBoardView(s.db, "ASH").rows.flatMap((r) => r.cards);
    expect(cards.map((c) => [c.key, c.needsRework])).toEqual([
      ["ASH-1", true],
      ["ASH-2", false],
    ]);
    const rows = listIssueRows(s.db, "ASH").rows;
    expect(rows.find((r) => r.key === "ASH-1")?.needsRework).toBe(true);

    // Being reworked, it stays listed with its claim until the hand-back.
    const again = s.run();
    s.next(again);
    expect(reworkIssues(s.db).issues[1]).toMatchObject({ key: "ASH-1", claim: { kind: "agent" } });
    s.done(again, 1);
    expect(reworkIssues(s.db).issues.map((i) => i.key)).toEqual(["OPS-1"]);
    archiveIssue(s.db, person, "OPS-1", T0);
    expect(reworkIssues(s.db)).toMatchObject({ issues: [], total: 0 });
  });

  it("pages by rank, and refuses a cursor it did not make", async () => {
    const count = REWORK_PAGE_SIZE + 2;
    const s = await setup(count);
    for (let n = 1; n <= count; n++) s.pull(n, `ASH-${n}`);
    for (let n = 1; n <= count; n++) s.review(n, "CHANGES_REQUESTED");
    await s.pass();
    const first = reworkIssues(s.db);
    expect(first.issues).toHaveLength(REWORK_PAGE_SIZE);
    expect(first.total).toBe(count);
    const second = reworkIssues(s.db, { cursor: first.nextCursor as string });
    expect(second).toMatchObject({ total: count, nextCursor: null });
    expect([...first.issues, ...second.issues].map((i) => i.key)).toEqual(
      Array.from({ length: count }, (_, i) => `ASH-${i + 1}`),
    );
    expect(() => reworkIssues(s.db, { cursor: "nope" })).toThrow(/cursor/);
  });
});
