import { describe, expect, it } from "vitest";
import {
  type CheckRun,
  changesRequestedBy,
  checkProblems,
  closedIssues,
  type Facts,
  fileProblems,
  isAdditiveMigration,
  judge,
  type PullFile,
  REQUIRED_CHECKS,
  reviewProblem,
  ticketAreas,
} from "./auto-merge.ts";

const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const file = (filename: string, extra: Partial<PullFile> = {}): PullFile => ({
  filename,
  status: "modified",
  patch: "",
  ...extra,
});
const green = (): CheckRun[] =>
  REQUIRED_CHECKS.map((name, i) => ({
    id: i + 1,
    name,
    status: "completed",
    conclusion: "success",
  }));
const ready = (): Facts => ({
  pull: {
    state: "open",
    draft: false,
    body: "Closes #205",
    mergeable: true,
    base: "main",
    headSha: SHA,
    sameRepo: true,
    labels: ["build-task", "model:sonnet"],
  },
  ticket: { state: "open", labels: ["auto-merge"], body: "## Areas\n\ncore, server\n\n## Model\n" },
  files: [file("packages/core/src/pull-requests.ts"), file("openapi.json")],
  migrations: [],
  checks: green(),
  statuses: [],
  reviews: [],
  comments: [`Auto-merge review: pass at ${SHA}`],
  behindBy: 0,
  mainSha: OLD,
  mainRun: { headSha: OLD, status: "completed", conclusion: "success" },
});

describe("judge", () => {
  it("is ready when every check holds, whatever the size", () => {
    const facts = ready();
    facts.files = Array.from({ length: 200 }, (_, i) => file(`packages/core/src/f${i}.ts`));
    expect(judge(facts)).toEqual({ outcome: "ready", owner: [], notYet: [] });
  });

  it.each<[string, (f: Facts) => void]>([
    ["no auto-merge label", (f) => f.ticket?.labels.splice(0)],
    ["a ticket waiting on an answer", (f) => f.ticket?.labels.push("needs-info")],
    ["no single ticket", (f) => Object.assign(f, { ticket: null })],
    ["another base", (f) => Object.assign(f.pull, { base: "claude/part-1" })],
    ["a fork", (f) => Object.assign(f.pull, { sameRepo: false })],
    ["no build-task label", (f) => f.pull.labels.splice(0)],
    ["a CI change", (f) => f.files.push(file(".github/workflows/ci.yml"))],
  ])("leaves the owner a pull request with %s", (_, change) => {
    const facts = ready();
    change(facts);
    expect(judge(facts).outcome).toBe("owner");
  });

  it.each<[string, (f: Facts) => void]>([
    ["a draft", (f) => Object.assign(f.pull, { draft: true })],
    ["conflicts", (f) => Object.assign(f.pull, { mergeable: false })],
    ["mergeability unknown", (f) => Object.assign(f.pull, { mergeable: null })],
    ["a branch behind main", (f) => Object.assign(f, { behindBy: 1 })],
    ["a red main", (f) => Object.assign(f.mainRun ?? {}, { conclusion: "failure" })],
    ["main still running", (f) => Object.assign(f.mainRun ?? {}, { status: "in_progress" })],
    ["a main run for an older commit", (f) => Object.assign(f, { mainSha: SHA })],
    ["no main run", (f) => Object.assign(f, { mainRun: null })],
    ["changes requested", (f) => f.reviews.push({ user: null, state: "CHANGES_REQUESTED" })],
    ["no review", (f) => f.comments.splice(0)],
    ["a missing check", (f) => f.checks.pop()],
  ])("waits on %s", (_, change) => {
    const facts = ready();
    change(facts);
    expect(judge(facts).outcome).toBe("not-yet");
  });
});

describe("closedIssues", () => {
  it("finds each closed issue once and ignores plain mentions", () => {
    expect(closedIssues("Closes #205\n\nfixes #205, resolves #7. See #195.")).toEqual([205, 7]);
    expect(closedIssues(null)).toEqual([]);
  });
});

describe("ticketAreas", () => {
  it("reads only the Areas section, also when it comes last", () => {
    const body = "## What to build\n\nweb\n\n## Areas\n\ncore, server\n\n## Model\n\ncli\n";
    expect(ticketAreas(body)).toEqual(["core", "server"]);
    expect(ticketAreas("## Areas\r\n\r\ncore, web\r\n\r\nNeeds a proof spec.")).toEqual([
      "core",
      "web",
    ]);
    expect(ticketAreas("core")).toEqual([]);
  });
});

describe("isAdditiveMigration", () => {
  it("allows new tables, columns and indexes", () => {
    const sql =
      "CREATE TABLE `a` (\n\t`id` integer\n);\n--> statement-breakpoint\n" +
      "ALTER TABLE `b` ADD `c` text;--> statement-breakpoint\n" +
      "CREATE UNIQUE INDEX `d` ON `b` (`c`) WHERE `c` = 1;";
    expect(isAdditiveMigration(sql)).toBe(true);
  });

  it.each([
    "DROP TABLE `a`;",
    "ALTER TABLE `a` RENAME TO `b`;",
    "ALTER TABLE `a` DROP COLUMN `b`;",
    "UPDATE `a` SET `b` = 1;",
    "CREATE TABLE `n` (`id` integer);--> statement-breakpoint\nINSERT INTO `n` SELECT * FROM `a`;",
  ])("refuses %s", (sql) => {
    expect(isAdditiveMigration(sql)).toBe(false);
  });
});

describe("fileProblems", () => {
  const areas = ["core", "server"];
  const added = { status: "added" };

  it("allows the ticket's areas, tests, docs and a new additive migration", () => {
    const path = "packages/core/migrations/1_x/migration.sql";
    const files = [
      file("packages/core/src/a.ts"),
      file("packages/server/src/app.ts", { patch: "@@ PUBLIC_ROUTES\n+route()" }),
      file("e2e/a.spec.ts"),
      file("CONTEXT.md"),
      file(path, added),
    ];
    const sql = "CREATE TABLE `a` (`id` integer);";
    expect(fileProblems(files, [{ path, sql }], areas)).toEqual([]);
  });

  it.each([
    file(".claude/settings.json"),
    file("scripts/auto-merge.ts"),
    file("docs/agents/build-loop.md"),
    file("packages/core/package.json"),
    file("pnpm-lock.yaml"),
    file("vitest.config.ts"),
    file("packages/core/src/tokens.ts"),
    file("packages/server/src/auth.test.ts"),
    file("packages/server/src/routes/sessions.ts"),
    file("packages/server/src/web.ts"),
    file("packages/web/src/app.tsx"),
    file("packages/core/src/new.ts", { previous_filename: "packages/core/src/auth.ts" }),
    file("packages/core/migrations/1_x/migration.sql"),
    file("packages/server/src/app.ts", { patch: '+export const PUBLIC_ROUTES = ["GET /x"]' }),
    file("packages/server/src/app.ts", { patch: undefined }),
  ])("refuses $filename ($status)", (changed) => {
    expect(fileProblems([changed], [], areas)).not.toEqual([]);
  });

  it("refuses a migration that moves data", () => {
    const path = "packages/core/migrations/1_x/migration.sql";
    expect(fileProblems([file(path, added)], [{ path, sql: "DROP TABLE `a`;" }], areas)).toEqual([
      `${path} does more than add tables, columns and indexes`,
    ]);
  });
});

describe("checkProblems", () => {
  it("takes the newest run of a check and ignores skipped ones", () => {
    const name = REQUIRED_CHECKS[0] ?? "";
    const rerun = { id: 100, name, status: "completed" };
    const checks = green();
    checks.push({ ...rerun, conclusion: "failure" });
    expect(checkProblems(checks, [])).toEqual([`check "${name}" ended failure`]);
    checks.push({ ...rerun, id: 101, conclusion: "success" });
    checks.push({ ...rerun, id: 102, conclusion: "skipped" });
    expect(checkProblems(checks, [])).toEqual([]);
  });

  it("counts other checks and commit statuses too", () => {
    const checks = [
      ...green(),
      { id: 100, name: "Publish UI proof", status: "queued", conclusion: null },
    ];
    expect(checkProblems(checks, [{ context: "ci/x", state: "failure" }])).toEqual([
      'check "Publish UI proof" is still running',
      'commit status "ci/x" is failure',
    ]);
  });
});

describe("reviewProblem", () => {
  it("needs the newest review to pass the head commit", () => {
    const pass = `Auto-merge review: pass at ${SHA}\n\nNothing found.`;
    expect(reviewProblem([pass, "Thanks"], SHA)).toBeNull();
    expect(reviewProblem([`Auto-merge review: pass at ${OLD}`], SHA)).toContain("head commit");
    expect(reviewProblem([pass, `Auto-merge review: findings at ${SHA}`], SHA)).toContain(
      "findings",
    );
  });
});

describe("changesRequestedBy", () => {
  it("lets a later approval clear a request, but not a plain comment", () => {
    const by = (state: string) => ({ user: { login: "emil" }, state });
    expect(changesRequestedBy([by("CHANGES_REQUESTED"), by("COMMENTED")])).toEqual(["emil"]);
    expect(changesRequestedBy([by("CHANGES_REQUESTED"), by("APPROVED")])).toEqual([]);
  });
});
