import { describe, expect, it } from "vitest";
import {
  AshlogError,
  addBlocker,
  archiveBoard,
  archiveIssue,
  claimIssue,
  claimNext,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  getIssue,
  listColumns,
  listIssueRows,
  moveIssue,
  moveToBoard,
  startRun,
  updateIssue,
} from "./index.ts";

const person = DEFAULT_PERSON;

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  const add = (type: "epic" | "story" | "task" | "bug", title: string, parent?: string) =>
    createIssue(db, person, "ASH", { type, title, parent }).key;
  const columnId = (name: string) => listColumns(db, "ASH").find((c) => c.name === name)?.id ?? 0;
  const keys = (input = {}) => listIssueRows(db, "ASH", input).rows.map((r) => r.key);
  return { db, add, columnId, keys };
}

describe("issue rows for the List view", () => {
  it("groups by epic in epic rank order, each epic first, rows by rank, No epic last", () => {
    const { db, add, keys } = setup();
    const loose = add("bug", "Loose"); // ASH-1
    const e1 = add("epic", "First epic"); // ASH-2
    const e2 = add("epic", "Second epic"); // ASH-3
    const a = add("story", "A", e1); // ASH-4
    const b = add("task", "B", e2); // ASH-5
    const c = add("task", "C", e1); // ASH-6
    const sub = add("task", "Sub of A", a); // ASH-7
    // New issues sit at the bottom: put e2 above e1 and C above A.
    moveIssue(db, person, e2, { position: "top" });
    moveIssue(db, person, c, { position: "top" });
    expect(keys()).toEqual([e2, b, e1, c, a, sub, loose]);

    const rows = listIssueRows(db, "ASH").rows;
    expect(rows.find((r) => r.key === sub)).toMatchObject({
      parentKey: a,
      epic: { key: e1, title: "First epic", issues: 3 },
    });
    expect(rows.find((r) => r.key === e2)?.epic).toEqual({
      key: e2,
      title: "Second epic",
      issues: 1,
    });
    expect(rows.find((r) => r.key === loose)?.epic).toBeNull();
  });

  it("reports blocked, open blockers and the claim as GET /issues/{ref} does", () => {
    const { db, add, columnId } = setup();
    const x = add("task", "X");
    const y = add("task", "Y");
    const z = add("task", "Z");
    addBlocker(db, person, x, { blocker: y });
    addBlocker(db, person, x, { blocker: z });
    moveIssue(db, person, z, { columnId: columnId("Done") });
    claimIssue(db, person, y);
    const rows = listIssueRows(db, "ASH").rows;
    for (const key of [x, y, z]) {
      const row = rows.find((r) => r.key === key);
      const issue = getIssue(db, key);
      expect(row?.blocked).toBe(issue.blocked);
      expect(row?.claim).toEqual(issue.claim);
    }
    expect(rows.find((r) => r.key === x)).toMatchObject({ blocked: true, blockedBy: [y] });
    expect(rows.find((r) => r.key === y)?.claim).toMatchObject({ kind: "person" });
    expect(rows.find((r) => r.key === z)?.blockedBy).toEqual([]);
  });

  it("names the harness of the agent run that holds an issue", () => {
    const { db, add, columnId } = setup();
    const key = add("task", "Agent work");
    const mine = add("task", "Mine");
    moveIssue(db, person, key, { columnId: columnId("Todo") });
    updateIssue(db, person, key, { readiness: "ready_for_agent" });
    claimIssue(db, person, mine);
    createToken(db, person, { kind: "agent", name: "night", agent: "night-loop" });
    const agent = { kind: "agent" as const, id: "night-loop" };
    const run = startRun(db, agent, { harness: "Claude Code", host: "cloud", sessionLink: "s" });
    claimNext(db, { ...agent, runId: run.id }, { boards: ["ASH"] });
    const rows = listIssueRows(db, "ASH").rows;
    expect(rows.find((r) => r.key === key)).toMatchObject({
      claim: { kind: "agent", id: "night-loop", runId: run.id },
      claimHarness: "Claude Code",
    });
    expect(rows.find((r) => r.key === mine)?.claimHarness).toBeNull();
  });

  it("hides archived issues and every issue of an archived board", () => {
    const { db, add, keys } = setup();
    const kept = add("task", "Kept");
    archiveIssue(db, person, add("task", "Gone"));
    expect(keys()).toEqual([kept]);
    archiveBoard(db, person, "ASH");
    expect(keys()).toEqual([]);
  });

  it("narrows by key, old key or title text, case-insensitive, keeping the groups", () => {
    const { db, add, keys } = setup();
    const epic = add("epic", "Lantern work");
    const shader = add("task", "Lantern shader", epic);
    add("task", "Camera", epic);
    const fog = add("bug", "Fog flickers");
    // A matching epic brings its whole group; a matching child keeps only itself.
    const camera = `ASH-${Number(shader.split("-")[1]) + 1}`;
    expect(keys({ q: "lantern" })).toEqual([epic, shader, camera]);
    expect(keys({ q: epic.toLowerCase() })).toEqual([epic, shader, camera]);
    expect(keys({ q: "LANTERN SH" })).toEqual([shader]);
    expect(keys({ q: "camera" })).toEqual([camera]);
    expect(keys({ q: fog.toLowerCase() })).toEqual([fog]);
    expect(keys({ q: "nothing like it" })).toEqual([]);
    const rows = listIssueRows(db, "ASH", { q: "shader" }).rows;
    expect(rows[0]?.epic).toEqual({ key: epic, title: "Lantern work", issues: 2 });

    createBoard(db, person, { key: "GAME", name: "Game" });
    const moved = moveToBoard(
      db,
      person,
      createIssue(db, person, "GAME", { type: "task", title: "Moved" }).key,
      {
        board: "ASH",
      },
    );
    expect(keys({ q: "GAME-1" })).toEqual([moved.key]);
    // A key on another board finds nothing here.
    createIssue(db, person, "GAME", { type: "task", title: "Stays" });
    expect(keys({ q: "GAME-2" })).toEqual([]);
  });

  it("filters by type, status and epic: AND across filters, OR within one", () => {
    const { db, add, columnId, keys } = setup();
    const loose = add("bug", "Loose"); // ASH-1
    const e1 = add("epic", "First"); // ASH-2
    const e2 = add("epic", "Second"); // ASH-3
    const a = add("story", "A", e1); // ASH-4
    const b = add("bug", "B", e2); // ASH-5
    const sub = add("task", "Sub of A", a); // ASH-6
    const done = columnId("Done");
    moveIssue(db, person, b, { columnId: done });
    moveIssue(db, person, loose, { columnId: done });

    expect(keys({ type: "bug" })).toEqual([b, loose]);
    expect(keys({ type: ["bug", "task"] })).toEqual([sub, b, loose]);
    expect(keys({ status: String(done) })).toEqual([b, loose]);
    // An epic filter keeps the epic's whole group, sub-issues included.
    expect(keys({ epic: e1 })).toEqual([e1, a, sub]);
    expect(keys({ epic: [e1, e2] })).toEqual([e1, a, sub, e2, b]);
    expect(keys({ epic: e2.toLowerCase(), status: [done] })).toEqual([b]);
    expect(keys({ type: "bug", status: done, epic: e1 })).toEqual([]);
    // An epic row still counts the issues the filters hide.
    const epicOnly = listIssueRows(db, "ASH", { type: "epic" }).rows;
    expect(epicOnly.map((r) => [r.key, r.epic?.issues])).toEqual([
      [e1, 2],
      [e2, 1],
    ]);
    // Filters keep paging stable.
    const first = listIssueRows(db, "ASH", { type: ["bug", "task"], limit: 2 });
    const rest = listIssueRows(db, "ASH", {
      type: ["bug", "task"],
      cursor: first.nextCursor ?? "",
    });
    expect([...first.rows, ...rest.rows].map((r) => r.key)).toEqual([sub, b, loose]);
  });

  it("matches nothing for an epic or column not on this board, and refuses an unknown type", () => {
    const { db, add, keys } = setup();
    const story = add("story", "Not an epic");
    createBoard(db, person, { key: "OTH", name: "Other" });
    const other = createIssue(db, person, "OTH", { type: "epic", title: "Elsewhere" }).key;
    const otherColumn = listColumns(db, "OTH")[0]?.id ?? 0;
    expect(keys({ epic: other })).toEqual([]);
    expect(keys({ epic: story })).toEqual([]);
    expect(keys({ epic: "ASH-99" })).toEqual([]);
    expect(keys({ status: otherColumn })).toEqual([]);
    expect(() => keys({ type: "chore" })).toThrow(AshlogError);
    expect(() => keys({ status: "todo" })).toThrow(AshlogError);
    expect(() => keys({ epic: "not a key" })).toThrow(AshlogError);
  });

  it("pages across groups with a cursor, without repeats or gaps", () => {
    const { db, add, keys } = setup();
    const e = add("epic", "Epic");
    for (let i = 0; i < 4; i++) add("task", `In ${i}`, e);
    for (let i = 0; i < 3; i++) add("task", `Out ${i}`);
    const all = keys();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listIssueRows(db, "ASH", { limit: 3, cursor });
      seen.push(...page.rows.map((r) => r.key));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(all);
    expect(all).toHaveLength(8);
  });

  it("refuses a bad cursor or limit and an unknown board", () => {
    const { db } = setup();
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (err) {
        if (err instanceof AshlogError) return err.code;
        throw err;
      }
      return "none";
    };
    expect(code(() => listIssueRows(db, "ASH", { cursor: "nope" }))).toBe("validation_failed");
    expect(code(() => listIssueRows(db, "ASH", { limit: 0 }))).toBe("validation_failed");
    expect(code(() => listIssueRows(db, "NOPE"))).toBe("not_found");
  });
});
