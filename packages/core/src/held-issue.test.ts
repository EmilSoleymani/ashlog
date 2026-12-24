import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issues } from "./db/schema.ts";
import * as core from "./index.ts";
import {
  type Actor,
  AshlogError,
  addBlocker,
  addComment,
  addEpicNote,
  archiveIssue,
  claimNext,
  createBoard,
  createIssue,
  createLabel,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  firstColumnId,
  getIssue,
  labelIssue,
  listColumns,
  moveIssue,
  removeBlocker,
  restoreIssue,
  setParent,
  startRun,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;
const session = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };

type Db = ReturnType<typeof createTestDatabase>;

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

function agentRun(db: Db): Actor {
  const loop: Actor = { kind: "agent", id: "night-loop" };
  return { ...loop, runId: startRun(db, loop, session).id };
}

/**
 * ASH-1 epic > ASH-2 (held by the agent's run) and ASH-3; ASH-4 is another epic.
 * The run then creates ASH-5 under ASH-2.
 */
function setup() {
  const db = createTestDatabase();
  createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createIssue(db, person, "ASH", { type: "epic", title: "Epic" });
  createIssue(db, person, "ASH", {
    type: "task",
    title: "Held",
    parent: "ASH-1",
    columnId: firstColumnId(db, "ASH", "todo"),
  });
  createIssue(db, person, "ASH", { type: "task", title: "Other", parent: "ASH-1" });
  createIssue(db, person, "ASH", { type: "epic", title: "Other epic" });
  createLabel(db, person, "ASH", { name: "ui" });
  updateIssue(db, person, "ASH-2", { readiness: "ready_for_agent" });
  const agent = agentRun(db);
  expect(claimNext(db, agent, { boards: ["ASH"] }).issue?.key).toBe("ASH-2");
  createIssue(db, agent, "ASH", { type: "task", title: "Mine", parent: "ASH-2" });
  const column = (category: string) => {
    const found = listColumns(db, "ASH").find((c) => c.category === category);
    if (!found) throw new Error(`no ${category} column`);
    return found.id;
  };
  return { db, agent, column };
}

describe("the held-issue limit on agent writes", () => {
  it("lets an agent edit its held issue: fields, column, labels", () => {
    const { db, agent, column } = setup();
    expect(updateIssue(db, agent, "ASH-2", { title: "Held, renamed" }).title).toBe("Held, renamed");
    expect(moveIssue(db, agent, "ASH-2", { columnId: column("in_review") }).statusCategory).toBe(
      "in_review",
    );
    expect(labelIssue(db, agent, "ASH-2", { label: "ui" }).labels).toEqual(["ui"]);
  });

  it("creates sub-issues under the held issue, records the run, and lets it edit them", () => {
    const { db, agent } = setup();
    const mine = getIssue(db, "ASH-5");
    expect(mine.parentKey).toBe("ASH-2");
    const row = db.select().from(issues).where(eq(issues.id, mine.id)).get();
    expect(row?.createdRunId).toBe(agent.runId);
    const ready = updateIssue(db, agent, "ASH-5", {
      title: "Mine, renamed",
      readiness: "ready_for_agent",
      modelTier: "light",
    });
    expect(ready).toMatchObject({ readiness: "ready_for_agent", modelTier: "light" });
    expect(archiveIssue(db, agent, "ASH-5").archivedAt).not.toBeNull();
    expect(restoreIssue(db, agent, "ASH-5").archivedAt).toBeNull();
  });

  it("allows blocked-by links that involve the held issue, either way round", () => {
    const { db, agent } = setup();
    expect(addBlocker(db, agent, "ASH-2", { blocker: "ASH-4" }).id).toBeDefined();
    expect(addBlocker(db, agent, "ASH-3", { blocker: "ASH-2" }).id).toBeDefined();
    expect(removeBlocker(db, agent, "ASH-3", "ASH-2").id).toBeDefined();
  });

  it("allows epic notes on the held issue's epic and comments on any issue", () => {
    const { db, agent } = setup();
    const note = addEpicNote(db, agent, "ASH-1", {
      kind: "learning",
      title: "Tip",
      body: "SQLite is fast.",
    });
    expect(note.kind).toBe("learning");
    expect(addComment(db, agent, "ASH-4", { body: "This looks off." }).actor).toMatchObject({
      kind: "agent",
    });
  });

  it("refuses every other write with outside_held_issue", () => {
    const { db, agent } = setup();
    const refused = [
      () => updateIssue(db, agent, "ASH-3", { title: "x" }),
      () => labelIssue(db, agent, "ASH-3", { label: "ui" }),
      () => archiveIssue(db, agent, "ASH-1"),
      () => createIssue(db, agent, "ASH", { type: "task", title: "Top level" }),
      () => createIssue(db, agent, "ASH", { type: "task", title: "x", parent: "ASH-3" }),
      () => addBlocker(db, agent, "ASH-3", { blocker: "ASH-4" }),
      () => addEpicNote(db, agent, "ASH-4", { kind: "learning", title: "x", body: "x" }),
      () => setParent(db, agent, "ASH-5", { parent: "ASH-3" }),
      () => setParent(db, agent, "ASH-5", { parent: null }),
      () => createBoard(db, agent, { key: "NEW", name: "New" }),
      () => createLabel(db, agent, "ASH", { name: "backend" }),
    ];
    for (const write of refused) expect(codeOf(write)).toBe("outside_held_issue");
    expect(getIssue(db, "ASH-3").title).toBe("Other");
  });

  it("refuses a sub-issue that a person or another run created under the held issue", () => {
    const { db, agent } = setup();
    createIssue(db, person, "ASH", { type: "task", title: "A person's", parent: "ASH-2" });
    expect(codeOf(() => updateIssue(db, agent, "ASH-6", { title: "x" }))).toBe(
      "outside_held_issue",
    );
    const other = agentRun(db);
    db.update(issues).set({ createdRunId: other.runId }).where(eq(issues.number, 5)).run();
    expect(codeOf(() => updateIssue(db, agent, "ASH-5", { title: "x" }))).toBe(
      "outside_held_issue",
    );
  });

  it("refuses readiness and model tier on the held issue itself", () => {
    const { db, agent } = setup();
    for (const change of [{ readiness: "needs_info" }, { modelTier: "frontier" }] as const) {
      expect(codeOf(() => updateIssue(db, agent, "ASH-2", change))).toBe("outside_held_issue");
    }
    // Sending the value it already has changes nothing, so it passes.
    expect(updateIssue(db, agent, "ASH-2", { readiness: "ready_for_agent" }).version).toBe(
      getIssue(db, "ASH-2").version,
    );
  });

  it("lets a run that holds nothing only comment", () => {
    const { db } = setup();
    const idle = agentRun(db);
    expect(codeOf(() => updateIssue(db, idle, "ASH-3", { title: "x" }))).toBe("outside_held_issue");
    expect(addComment(db, idle, "ASH-3", { body: "Noticed a typo." }).body).toBe("Noticed a typo.");
  });

  it("leaves person tokens unaffected", () => {
    const { db } = setup();
    expect(updateIssue(db, person, "ASH-3", { readiness: "ready_for_agent" }).readiness).toBe(
      "ready_for_agent",
    );
    expect(setParent(db, person, "ASH-5", { parent: null }).parentKey).toBeNull();
  });
});

// Every exported core function that takes (db, actor, ...) is a write (or a
// person-only read). Each must be listed here with what an agent outside its
// held issue gets, so a new write cannot ship without the check.
describe("every core write is guarded", () => {
  const OUTSIDE = "outside_held_issue";
  type Case = (db: Db, agent: Actor) => unknown;
  const cases: Record<string, { code: string | null; call: Case }> = {
    createBoard: {
      code: OUTSIDE,
      call: (db, a) => core.createBoard(db, a, { key: "X", name: "x" }),
    },
    updateBoard: { code: OUTSIDE, call: (db, a) => core.updateBoard(db, a, "ASH", { name: "x" }) },
    archiveBoard: { code: OUTSIDE, call: (db, a) => core.archiveBoard(db, a, "ASH") },
    restoreBoard: { code: OUTSIDE, call: (db, a) => core.restoreBoard(db, a, "ASH") },
    addColumn: {
      code: OUTSIDE,
      call: (db, a) => core.addColumn(db, a, "ASH", { name: "QA", category: "in_review" }),
    },
    updateColumn: {
      code: OUTSIDE,
      call: (db, a) => core.updateColumn(db, a, "ASH", firstColumn(db), { name: "x" }),
    },
    removeColumn: {
      code: OUTSIDE,
      call: (db, a) => core.removeColumn(db, a, "ASH", firstColumn(db)),
    },
    createLabel: { code: OUTSIDE, call: (db, a) => core.createLabel(db, a, "ASH", { name: "x" }) },
    updateLabel: {
      code: OUTSIDE,
      call: (db, a) => core.updateLabel(db, a, "ASH", 1, { name: "x" }),
    },
    labelIssue: {
      code: OUTSIDE,
      call: (db, a) => core.labelIssue(db, a, "ASH-3", { label: "ui" }),
    },
    unlabelIssue: { code: OUTSIDE, call: (db, a) => core.unlabelIssue(db, a, "ASH-3", "ui") },
    createIssue: {
      code: OUTSIDE,
      call: (db, a) => core.createIssue(db, a, "ASH", { type: "task", title: "x" }),
    },
    createIssues: {
      code: OUTSIDE,
      call: (db, a) => core.createIssues(db, a, "ASH", { issues: [{ type: "task", title: "x" }] }),
    },
    updateIssue: {
      code: OUTSIDE,
      call: (db, a) => core.updateIssue(db, a, "ASH-3", { title: "x" }),
    },
    editIssue: {
      code: OUTSIDE,
      call: (db, a) => core.editIssue(db, a, "ASH-3", { title: "x", addLabels: ["ui"] }),
    },
    moveIssue: { code: OUTSIDE, call: (db, a) => core.moveIssue(db, a, "ASH-3", {}) },
    moveToBoard: {
      code: OUTSIDE,
      call: (db, a) => core.moveToBoard(db, a, "ASH-4", { board: "ASH" }),
    },
    setParent: { code: OUTSIDE, call: (db, a) => core.setParent(db, a, "ASH-3", { parent: null }) },
    archiveIssue: { code: OUTSIDE, call: (db, a) => core.archiveIssue(db, a, "ASH-3") },
    restoreIssue: { code: OUTSIDE, call: (db, a) => core.restoreIssue(db, a, "ASH-3") },
    addBlocker: {
      code: OUTSIDE,
      call: (db, a) => core.addBlocker(db, a, "ASH-3", { blocker: "ASH-4" }),
    },
    removeBlocker: { code: OUTSIDE, call: (db, a) => core.removeBlocker(db, a, "ASH-3", "ASH-4") },
    addPullRequestLink: {
      code: OUTSIDE,
      call: (db, a) =>
        core.addPullRequestLink(db, a, "ASH-3", { url: "https://github.com/octo/game/pull/1" }),
    },
    removePullRequestLink: {
      code: OUTSIDE,
      call: (db, a) =>
        core.removePullRequestLink(db, a, "ASH-3", { url: "https://github.com/octo/game/pull/1" }),
    },
    addEpicNote: {
      code: OUTSIDE,
      call: (db, a) =>
        core.addEpicNote(db, a, "ASH-4", { kind: "learning", title: "x", body: "x" }),
    },
    editEpicNote: { code: OUTSIDE, call: (db, a) => core.editEpicNote(db, a, "ASH-4", 1, {}) },
    // Comments are allowed anywhere; editing one is the author's alone.
    addComment: { code: null, call: (db, a) => core.addComment(db, a, "ASH-3", { body: "x" }) },
    editComment: {
      code: null,
      call: (db, a) => {
        const { id } = core.addComment(db, a, "ASH-3", { body: "x" });
        return core.editComment(db, a, "ASH-3", id, { body: "y" });
      },
    },
    // Person-only: refused to every agent before the limit matters.
    claimIssue: { code: "person_only", call: (db, a) => core.claimIssue(db, a, "ASH-3") },
    releaseIssue: { code: "person_only", call: (db, a) => core.releaseIssue(db, a, "ASH-2") },
    // Agents ask only in a needs_person hand-back, on the issue their run holds.
    askQuestion: {
      code: "person_only",
      call: (db, a) =>
        core.askQuestion(db, a, "ASH-2", {
          question: "Which?",
          options: [
            { label: "A", consequence: "a" },
            { label: "B", consequence: "b" },
          ],
          recommended: "A",
          reason: "r",
        }),
    },
    answerQuestion: {
      code: "person_only",
      call: (db, a) => core.answerQuestion(db, a, 1, { text: "x" }),
    },
    withdrawQuestion: {
      code: "person_only",
      call: (db, a) => core.withdrawQuestion(db, a, 1, { reason: "x" }),
    },
    listChannels: { code: "person_only", call: (db, a) => core.listChannels(db, a, "ASH") },
    listNotificationAttempts: {
      code: "person_only",
      call: (db, a) => core.listNotificationAttempts(db, a, "ASH", 1),
    },
    addChannel: {
      code: "person_only",
      call: (db, a) =>
        core.addChannel(db, channels, a, "ASH", { kind: "discord", secret: "x" } as never),
    },
    updateChannel: {
      code: "person_only",
      call: (db, a) => core.updateChannel(db, channels, a, "ASH", 1, {}),
    },
    removeChannel: { code: "person_only", call: (db, a) => core.removeChannel(db, a, "ASH", 1) },
    listGitHubConnections: {
      code: "person_only",
      call: (db, a) => core.listGitHubConnections(db, a),
    },
    addGitHubConnection: {
      code: "person_only",
      call: (db, a) => core.addGitHubConnection(db, channels, a, { token: "ghp_x" }),
    },
    replaceGitHubConnectionToken: {
      code: "person_only",
      call: (db, a) => core.replaceGitHubConnectionToken(db, channels, a, 1, { token: "ghp_x" }),
    },
    setGitHubWriteBack: {
      code: "person_only",
      call: (db, a) => core.setGitHubWriteBack(db, channels, a, 1, { comments: true }),
    },
    removeGitHubConnection: {
      code: "person_only",
      call: (db, a) => core.removeGitHubConnection(db, a, 1),
    },
    startGitHubApp: {
      code: "person_only",
      call: (db, a) => core.startGitHubApp(db, channels, a, { origin: "http://127.0.0.1:3000" }),
    },
    convertGitHubApp: {
      code: "person_only",
      call: (db, a) => core.convertGitHubApp(db, channels, a, "state", { code: "x" }),
    },
    checkGitHubAppInstall: {
      code: "person_only",
      call: (db, a) => core.checkGitHubAppInstall(db, channels, a, 1),
    },
    enableGitHubWebhooks: {
      code: "person_only",
      call: (db, a) =>
        core.enableGitHubWebhooks(db, channels, a, 1, { publicUrl: "https://x.example.com" }),
    },
    disableGitHubWebhooks: {
      code: "person_only",
      call: (db, a) => core.disableGitHubWebhooks(db, a, 1),
    },
    listWatchedRepos: { code: null, call: (db, a) => core.listWatchedRepos(db, a, "ASH") },
    watchRepo: {
      code: "person_only",
      call: (db, a) => core.watchRepo(db, a, "ASH", { repo: "octo/game" }),
    },
    updateWatchedRepo: {
      code: "person_only",
      call: (db, a) => core.updateWatchedRepo(db, a, "ASH", "octo/game", { default: true }),
    },
    unwatchRepo: {
      code: "person_only",
      call: (db, a) => core.unwatchRepo(db, a, "ASH", "octo/game"),
    },
    createToken: {
      code: "person_only",
      call: (db, a) => core.createToken(db, a, { kind: "person", name: "x" }),
    },
    listTokens: { code: "person_only", call: (db, a) => core.listTokens(db, a) },
    revokeToken: { code: "person_only", call: (db, a) => core.revokeToken(db, a, 1) },
    // The run's own workflow: these change only the run and the claim it holds.
    startRun: { code: null, call: (db, a) => core.startRun(db, a, session) },
    requireRun: { code: null, call: (db, a) => core.requireRun(db, a, a.runId) },
    heartbeat: { code: null, call: (db, a) => core.heartbeat(db, a) },
    claimNext: {
      code: "run_holds_claim",
      call: (db, a) => core.claimNext(db, a, { boards: ["ASH"] }),
    },
    handBack: {
      code: null,
      call: (db, a) => core.handBack(db, a, { outcome: "gave_up", summary: "x" }),
    },
    endRun: { code: null, call: (db, a) => core.endRun(db, a) },
  };

  const channels: core.ChannelContext = {
    box: core.ephemeralSecretBox(),
    env: {},
    resolve: async () => [],
  };

  function firstColumn(db: Db): number {
    return listColumns(db, "ASH")[0]?.id ?? 0;
  }

  it("lists every exported function that takes (db, actor)", () => {
    const takesActor = Object.entries(core)
      .filter(([, value]) => typeof value === "function")
      .filter(([, fn]) =>
        /^(async\s+)?function\s*\w*\s*\(\s*db\s*,\s*(ctx\s*,\s*)?actor\b/.test(String(fn)),
      )
      .map(([name]) => name)
      .sort();
    expect(takesActor).toEqual(Object.keys(cases).sort());
  });

  for (const [name, { code, call }] of Object.entries(cases)) {
    it(`${name}: ${code ?? "allowed"} for an agent outside its held issue`, async () => {
      const { db, agent } = setup();
      const outcome = await Promise.resolve()
        .then(() => call(db, agent))
        .then(
          () => undefined,
          (err) => (err instanceof AshlogError ? err.code : Promise.reject(err)),
        );
      expect(outcome).toBe(code ?? undefined);
    });
  }
});
