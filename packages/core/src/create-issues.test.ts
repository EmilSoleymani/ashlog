import { describe, expect, it } from "vitest";
import {
  type Actor,
  AshlogError,
  type CreateIssuesItem,
  claimNext,
  createBoard,
  createIssue,
  createIssues,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  firstColumnId,
  getIssue,
  getIssueDetail,
  listColumns,
  listIssueActivity,
  listIssues,
  startRun,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;
type Db = ReturnType<typeof createTestDatabase>;

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  createBoard(db, person, { key: "GAME", name: "Game" });
  createIssue(db, person, "ASH", { type: "epic", title: "Existing epic" }); // ASH-1
  createIssue(db, person, "GAME", { type: "task", title: "Game task" }); // GAME-1
  return db;
}

function failure(fn: () => unknown): AshlogError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err;
    throw err;
  }
  throw new Error("expected the call to fail");
}

const task = (title: string, more: Partial<CreateIssuesItem> = {}): CreateIssuesItem => ({
  type: "task",
  title,
  ...more,
});

/** Every issue on ASH, keys only. */
const keys = (db: Db) =>
  listIssues(db, "ASH", { limit: 100 })
    .issues.map((i) => i.key)
    .sort();

describe("createIssues", () => {
  it("creates the items in order and maps each temporary ref to its key", () => {
    const db = setup();
    const result = createIssues(db, person, "ASH", {
      issues: [task("One", { ref: "one" }), task("Two"), task("Three", { ref: "three" })],
    });
    expect(result.created).toEqual([
      { ref: "one", key: "ASH-2" },
      { ref: null, key: "ASH-3" },
      { ref: "three", key: "ASH-4" },
    ]);
    expect(getIssue(db, "ASH-3")).toMatchObject({ title: "Two", readiness: "needs_triage" });
  });

  it("starts items in the first Backlog column unless they name a column", () => {
    const db = setup();
    const cols = listColumns(db, "ASH");
    const backlog = cols.find((c) => c.category === "backlog");
    const todo = cols.find((c) => c.category === "todo");
    createIssues(db, person, "ASH", {
      issues: [task("Default"), task("Named", { columnId: todo?.id })],
    });
    expect(getIssue(db, "ASH-2").columnId).toBe(backlog?.id);
    expect(getIssue(db, "ASH-3").columnId).toBe(todo?.id);
  });

  it("refuses 0 and 51 items and accepts 50", () => {
    const db = setup();
    expect(failure(() => createIssues(db, person, "ASH", { issues: [] })).code).toBe(
      "validation_failed",
    );
    const many = Array.from({ length: 51 }, (_, i) => task(`T${i}`));
    expect(failure(() => createIssues(db, person, "ASH", { issues: many })).code).toBe(
      "validation_failed",
    );
    expect(keys(db)).toEqual(["ASH-1"]);
    expect(createIssues(db, person, "ASH", { issues: many.slice(0, 50) }).created).toHaveLength(50);
  });

  it("resolves temporary refs as parents, even when the parent comes later", () => {
    const db = setup();
    const { created } = createIssues(db, person, "ASH", {
      issues: [
        task("Story", { ref: "story", parent: "epic" }),
        { type: "epic", title: "New epic", ref: "epic" },
        task("Sub", { parent: "story" }),
        task("Under existing", { parent: "ASH-1" }),
      ],
    });
    const key = (i: number) => created[i]?.key as string;
    expect(getIssue(db, key(0)).parentKey).toBe(key(1));
    expect(getIssue(db, key(2)).parentKey).toBe(key(0));
    expect(getIssue(db, key(3)).parentKey).toBe("ASH-1");
  });

  it("resolves temporary refs and existing issues as blockers", () => {
    const db = setup();
    const { created } = createIssues(db, person, "ASH", {
      issues: [task("Later", { blockedBy: ["first", "GAME-1"] }), task("First", { ref: "first" })],
    });
    const detail = getIssueDetail(db, created[0]?.key as string);
    expect(detail.blockedBy.map((i) => i.key)).toEqual(["ASH-3", "GAME-1"]);
    expect(detail.blocked).toBe(true);
  });

  it("records the same activity as one-by-one creates", () => {
    const db = setup();
    createIssues(db, person, "ASH", {
      issues: [task("A", { ref: "a", parent: "ASH-1" }), task("B", { blockedBy: ["a"] })],
    });
    const actions = (key: string) => listIssueActivity(db, key).activity.map((e) => e.action);
    expect(actions("ASH-2")).toEqual(
      expect.arrayContaining(["issue.created", "issue.parent_changed", "issue.blocking_added"]),
    );
    expect(actions("ASH-3")).toEqual(expect.arrayContaining(["issue.blocker_added"]));
  });

  describe("fails the whole call, naming the item, and writes nothing", () => {
    const cases: [string, CreateIssuesItem[], string, string][] = [
      ["an invalid title", [task("Fine"), task("")], "validation_failed", "issues.1.title"],
      [
        "a ref that looks like an issue key",
        [task("A", { ref: "ASH-9" })],
        "validation_failed",
        "issues.0.ref",
      ],
      [
        "a ref used twice",
        [task("A", { ref: "a" }), task("B", { ref: "a" })],
        "validation_failed",
        'issues[1] (ref "a")',
      ],
      [
        "an unknown parent",
        [task("A"), task("B", { ref: "b", parent: "ASH-99" })],
        "not_found",
        'issues[1] (ref "b"): Issue ASH-99 not found',
      ],
      [
        "an unknown blocker",
        [task("A", { blockedBy: ["nope"] })],
        "not_found",
        "issues[0]: Issue nope not found",
      ],
      [
        "a parent loop between items",
        [task("A", { ref: "a", parent: "b" }), task("B", { ref: "b", parent: "a" })],
        "parent_cycle",
        "issues[",
      ],
      [
        "a blocker cycle between items",
        [task("A", { ref: "a", blockedBy: ["b"] }), task("B", { ref: "b", blockedBy: ["a"] })],
        "link_cycle",
        'issues[1] (ref "b")',
      ],
      [
        "a hierarchy break (a sub-issue under a sub-issue)",
        [
          task("Story", { ref: "s", parent: "ASH-1" }),
          task("Sub", { ref: "sub", parent: "s" }),
          task("Too deep", { parent: "sub" }),
        ],
        "hierarchy_invalid",
        "issues[2]",
      ],
      [
        "a parent on another board",
        [task("A", { parent: "GAME-1" })],
        "hierarchy_invalid",
        "issues[0]",
      ],
    ];
    for (const [name, items, code, where] of cases) {
      it(name, () => {
        const db = setup();
        const err = failure(() => createIssues(db, person, "ASH", { issues: items }));
        expect(err.code).toBe(code);
        expect(err.message).toContain(where);
        expect(keys(db)).toEqual(["ASH-1"]);
        // The board's numbering is untouched too: the next issue is still ASH-2.
        expect(createIssue(db, person, "ASH", { type: "task", title: "Next" }).key).toBe("ASH-2");
      });
    }
  });
});

describe("createIssues within the held-issue limit", () => {
  const session = { harness: "Claude Code", host: "cloud", sessionLink: "https://s/1" };

  /** ASH-1 epic > ASH-3 held by the agent's run; ASH-4 is someone else's task. */
  function held() {
    const db = setup();
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    createIssue(db, person, "ASH", {
      type: "task",
      title: "Held",
      parent: "ASH-1",
      columnId: firstColumnId(db, "ASH", "todo"),
    }); // ASH-2
    createIssue(db, person, "ASH", { type: "task", title: "Other" }); // ASH-3
    updateIssue(db, person, "ASH-2", { readiness: "ready_for_agent" });
    const loop: Actor = { kind: "agent", id: "night-loop" };
    const agent: Actor = { ...loop, runId: startRun(db, loop, session).id };
    expect(claimNext(db, agent, { boards: ["ASH"] }).issue?.key).toBe("ASH-2");
    return { db, agent };
  }

  it("lets an agent create sub-issues under its held issue, linked to it", () => {
    const { db, agent } = held();
    const { created } = createIssues(db, agent, "ASH", {
      issues: [
        task("Part one", { ref: "one", parent: "ASH-2" }),
        task("Part two", { parent: "ASH-2" }),
      ],
    });
    expect(created.map((c) => c.key)).toEqual(["ASH-4", "ASH-5"]);
    expect(getIssue(db, "ASH-4").parentKey).toBe("ASH-2");
  });

  it("fails the whole call when one item breaks the limit", () => {
    const { db, agent } = held();
    const top = failure(() =>
      createIssues(db, agent, "ASH", {
        issues: [task("Fine", { parent: "ASH-2" }), task("Top level", { ref: "top" })],
      }),
    );
    expect(top.code).toBe("outside_held_issue");
    expect(top.message).toContain('issues[1] (ref "top")');
    const link = failure(() =>
      createIssues(db, agent, "ASH", {
        issues: [task("Fine", { parent: "ASH-2", blockedBy: ["ASH-3"] })],
      }),
    );
    expect(link.code).toBe("outside_held_issue");
    expect(keys(db)).toEqual(["ASH-1", "ASH-2", "ASH-3"]);
  });
});
