import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PERSON } from "../actors.ts";
import { listColumns } from "../columns.ts";
import { listIssues } from "../issue-list.ts";
import { createIssue, getIssue } from "../issues.ts";
import { createTestDatabase, latestSchemaVersion, openDatabase, schemaVersion } from "./index.ts";
import { applyMigrations, closeSqlite, openSqlite } from "./sqlite.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ashlog-db-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const backups = () => readdirSync(dir).filter((f) => f.endsWith(".bak"));

describe("openDatabase", () => {
  it("knows at least one migration", () => {
    expect(latestSchemaVersion()).toBeGreaterThan(0);
  });

  it("migrates a new file without a backup, since there is nothing to save", () => {
    const opened = openDatabase(join(dir, "ashlog.db"));
    expect(opened.backupPath).toBeUndefined();
    expect(schemaVersion(opened.db)).toBe(latestSchemaVersion());
    opened.close();
    expect(backups()).toEqual([]);
  });

  it("saves a copy next to an existing file before migrating it", () => {
    const path = join(dir, "ashlog.db");
    // An empty but existing file stands in for a database from an older version.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE legacy (x INTEGER); INSERT INTO legacy VALUES (42);");
    old.close();

    const opened = openDatabase(path, new Date("2026-12-08T10:00:00Z"));
    expect(opened.backupPath).toBe(`${path}.v0-2026-12-08T10-00-00-000Z.bak`);
    expect(schemaVersion(opened.db)).toBe(latestSchemaVersion());
    opened.close();

    const backup = new DatabaseSync(opened.backupPath as string);
    expect(backup.prepare("SELECT x FROM legacy").get()).toEqual({ x: 42 });
    expect(backup.prepare("SELECT name FROM sqlite_master WHERE name = 'meta'").get()).toBe(
      undefined,
    );
    backup.close();
  });

  it("does not migrate or back up again on a second start", () => {
    const path = join(dir, "ashlog.db");
    openDatabase(path).close();
    const second = openDatabase(path);
    expect(second.backupPath).toBeUndefined();
    expect(schemaVersion(second.db)).toBe(latestSchemaVersion());
    second.close();
    expect(backups()).toEqual([]);
    expect(existsSync(path)).toBe(true);
  });
});

describe("the columns migration", () => {
  it("gives boards made before columns existed the six default columns", () => {
    const path = join(dir, "ashlog.db");
    const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
    const before = join(dir, "migrations");
    for (const name of readdirSync(migrations).filter((n) => n < "20261208134142")) {
      cpSync(join(migrations, name), join(before, name), { recursive: true });
    }
    const old = openSqlite(path);
    applyMigrations(old, before);
    old.$client.exec(
      "INSERT INTO boards (key, name, owner_id, created_at, updated_at) VALUES ('ASH', 'Ashlog', 'default', 't', 't')",
    );
    closeSqlite(old);

    const opened = openDatabase(path);
    expect(listColumns(opened.db, "ASH").map((c) => [c.position, c.category])).toEqual([
      [0, "backlog"],
      [1, "todo"],
      [2, "in_progress"],
      [3, "in_review"],
      [4, "done"],
      [5, "canceled"],
    ]);
    opened.close();
  });
});

describe("the rank migration", () => {
  it("ranks existing issues, older first, and new issues go below them", () => {
    const path = join(dir, "ashlog.db");
    const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
    const before = join(dir, "migrations");
    for (const name of readdirSync(migrations).filter((n) => n < "20261208142532")) {
      cpSync(join(migrations, name), join(before, name), { recursive: true });
    }
    const old = openSqlite(path);
    applyMigrations(old, before);
    old.$client.exec(`
      INSERT INTO boards (key, name, owner_id, next_issue_number, created_at, updated_at)
        VALUES ('ASH', 'Ashlog', 'default', 12, 't', 't');
      INSERT INTO columns (board_id, name, category, position, created_at, updated_at)
        VALUES (1, 'Todo', 'todo', 0, 't', 't'), (1, 'Done', 'done', 1, 't', 't');
      INSERT INTO issues (board_id, column_id, number, type, title, readiness, created_at, updated_at)
        VALUES (1, 1, 11, 'task', 'eleven', 'needs_triage', 't', 't'),
               (1, 1, 2, 'task', 'two', 'needs_triage', 't', 't');`);
    closeSqlite(old);

    const opened = openDatabase(path);
    createIssue(opened.db, DEFAULT_PERSON, "ASH", { type: "task", title: "new" });
    const keys = listIssues(opened.db, "ASH").issues.map((i) => i.key);
    expect(keys).toEqual(["ASH-2", "ASH-11", "ASH-12"]);
    opened.close();
  });
});

describe("the pull requests migration", () => {
  it("turns hand-back links into pull request records and links, losing nothing", () => {
    const path = join(dir, "ashlog.db");
    const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
    const before = join(dir, "migrations");
    for (const name of readdirSync(migrations).filter((n) => n < "20261221005454")) {
      cpSync(join(migrations, name), join(before, name), { recursive: true });
    }
    const old = openSqlite(path);
    applyMigrations(old, before);
    const pr = "https://github.com/acme/app/pull/12";
    old.$client.exec(`
      INSERT INTO boards (key, name, owner_id, next_issue_number, created_at, updated_at)
        VALUES ('ASH', 'Ashlog', 'default', 3, 't', 't');
      INSERT INTO columns (board_id, name, category, position, created_at, updated_at)
        VALUES (1, 'Todo', 'todo', 0, 't', 't');
      INSERT INTO issues (board_id, column_id, number, type, title, readiness, rank, created_at, updated_at)
        VALUES (1, 1, 1, 'task', 'one', 'needs_triage', 'a', 't', 't'),
               (1, 1, 2, 'task', 'two', 'needs_triage', 'b', 't', 't');
      INSERT INTO issue_pull_requests (issue_id, url, run_id, created_at) VALUES
        (1, '${pr}', NULL, '2026-12-01'),
        (1, 'https://github.com/acme/pull/pull/3', NULL, '2026-12-02'),
        (2, '${pr}', NULL, '2026-12-03');`);
    closeSqlite(old);

    const opened = openDatabase(path);
    expect(getIssue(opened.db, "ASH-1").pullRequests).toEqual([
      pr,
      "https://github.com/acme/pull/pull/3",
    ]);
    expect(getIssue(opened.db, "ASH-2").pullRequests).toEqual([pr]);
    expect(
      opened.db.$client
        .prepare("SELECT repo, number, url, state FROM pull_requests ORDER BY id")
        .all(),
    ).toEqual([
      { repo: "acme/app", number: 12, url: pr, state: null },
      { repo: "acme/pull", number: 3, url: "https://github.com/acme/pull/pull/3", state: null },
    ]);
    expect(
      opened.db.$client
        .prepare("SELECT issue_id, source, created_at FROM pull_request_links ORDER BY created_at")
        .all(),
    ).toEqual([
      { issue_id: 1, source: "hand_back", created_at: "2026-12-01" },
      { issue_id: 1, source: "hand_back", created_at: "2026-12-02" },
      { issue_id: 2, source: "hand_back", created_at: "2026-12-03" },
    ]);
    opened.close();
  });
});

describe("createTestDatabase", () => {
  it("gives each call its own fresh, fully migrated database", () => {
    const a = createTestDatabase();
    const b = createTestDatabase();
    a.$client.exec("INSERT INTO meta (key, value) VALUES ('k', 'a')");
    expect(b.$client.prepare("SELECT count(*) AS n FROM meta").get()).toEqual({ n: 0 });
    expect(schemaVersion(a)).toBe(latestSchemaVersion());
  });
});

describe("the database module", () => {
  it("is the only place that imports node:sqlite", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const importers = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => /^[a-z]+[/\\]src[/\\].*\.tsx?$/.test(f) && !f.endsWith(".test.ts"))
      .filter((f) => /from "node:sqlite"/.test(readFileSync(join(root, f), "utf8")))
      .map((f) => relative(root, join(root, f)).replaceAll("\\", "/"));
    expect(importers).toEqual(["core/src/db/sqlite.ts"]);
  });
});
