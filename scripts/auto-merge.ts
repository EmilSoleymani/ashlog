// The one way a build task may merge its own pull request (ADR 0020,
// docs/agents/auto-merge.md). Every check that can be made from GitHub's data
// is made here; .claude/settings.json keeps denying direct merge calls.
//
//   node scripts/auto-merge.ts check <pr>   say what stands in the way
//   node scripts/auto-merge.ts merge <pr>   the same checks, then merge
//
// Exit codes: 0 ready (or merged), 2 not yet (fix or wait, then run it again),
// 3 leave the pull request to the owner. Calls GitHub through `gh api`.
import { execFileSync } from "node:child_process";

const REPO = "EmilSoleymani/ashlog";
export const REVIEW_PREFIX = "Auto-merge review:";

/** The checks that must have passed on the head commit: the PR run plus the full matrix. */
export const REQUIRED_CHECKS = [
  "Check (Linux, Node 26)",
  "UI proof required",
  ...["ubuntu-latest", "windows-latest", "macos-15-intel"].flatMap((os) =>
    ["24.15", "26"].map((node) => `Main (${os}, Node ${node})`),
  ),
];

export interface PullFile {
  filename: string;
  previous_filename?: string;
  status: string;
  patch?: string | undefined;
}
export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}
export interface Review {
  user: { login: string } | null;
  state: string;
}
export interface Facts {
  pull: {
    state: string;
    draft: boolean;
    body: string | null;
    mergeable: boolean | null;
    base: string;
    headSha: string;
    sameRepo: boolean;
    labels: string[];
  };
  /** The ticket the body closes; null when it does not close exactly one. */
  ticket: { state: string; labels: string[]; body: string | null } | null;
  files: PullFile[];
  /** The SQL of every migration the pull request adds. */
  migrations: { path: string; sql: string }[];
  checks: CheckRun[];
  /** Commit statuses, newest per context. */
  statuses: { context: string; state: string }[];
  reviews: Review[];
  /** Bodies of the pull request's comments, oldest first. */
  comments: string[];
  /** Commits on main that the branch does not have. */
  behindBy: number;
  mainSha: string;
  mainRun: { headSha: string; status: string; conclusion: string | null } | null;
}

export interface Verdict {
  outcome: "ready" | "not-yet" | "owner";
  /** Why it is the owner's. */
  owner: string[];
  /** What to fix or wait for. */
  notYet: string[];
}

/** The issues a pull request body closes, once each. */
export function closedIssues(body: string | null): number[] {
  const matches = (body ?? "").matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)/gi);
  return [...new Set([...matches].map((m) => Number(m[1])))];
}

/** The packages a ticket's "## Areas" section names. */
export function ticketAreas(body: string | null): string[] {
  const section = /^## Areas[ \t]*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(body ?? "")?.[1] ?? "";
  return ["core", "server", "web", "cli"].filter((area) =>
    new RegExp(`\\b${area}\\b`).test(section),
  );
}

/** True when a migration only adds tables, columns and indexes. */
export function isAdditiveMigration(sql: string): boolean {
  const statements = sql
    .replace(/--.*$/gm, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  return statements.every((s) =>
    /^(CREATE\s+TABLE|CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE\s+\S+\s+ADD)\s/i.test(s),
  );
}

const MIGRATIONS = "packages/core/migrations/";

const OWNER_ONLY: { what: string; test: RegExp }[] = [
  { what: "CI", test: /^\.github\// },
  {
    what: "the build rules",
    test: /^(\.claude\/|scripts\/|docs\/adr\/|docs\/agents\/|CLAUDE\.md$)/,
  },
  {
    what: "dependencies or tool config",
    test: /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|biome\.json|\.npmrc|tsconfig[^/]*\.json|[^/]+\.config\.ts)$/,
  },
  {
    what: "auth, tokens or secrets",
    test: /^packages\/.*\/(auth|tokens?|sessions?|session-cookie|secrets?|github-apps)(\.[\w-]+)*\.tsx?$/,
  },
  { what: "the public web routes", test: /^packages\/server\/src\/web(\.test)?\.ts$/ },
];

/** Why the changed files make the pull request the owner's; empty when they do not. */
export function fileProblems(
  files: PullFile[],
  migrations: { path: string; sql: string }[],
  areas: string[],
): string[] {
  const problems: string[] = [];
  for (const file of files) {
    for (const path of [file.filename, file.previous_filename]) {
      if (!path) continue;
      for (const rule of OWNER_ONLY) {
        if (rule.test.test(path)) problems.push(`${path} is part of ${rule.what}`);
      }
      const area = /^packages\/([^/]+)\//.exec(path)?.[1];
      if (area && !areas.includes(area)) {
        problems.push(
          `${path} is outside the ticket's areas (${areas.join(", ") || "none named"})`,
        );
      }
      if (path.startsWith(MIGRATIONS) && file.status !== "added") {
        problems.push(`${path} changes a migration that is already on main`);
      }
    }
    if (file.filename === "packages/server/src/app.ts") {
      if (file.patch === undefined || /^[+-].*PUBLIC_ROUTES/m.test(file.patch)) {
        problems.push(`${file.filename} may change PUBLIC_ROUTES`);
      }
    }
  }
  for (const { path, sql } of migrations) {
    if (!isAdditiveMigration(sql)) {
      problems.push(`${path} does more than add tables, columns and indexes`);
    }
  }
  return problems;
}

/** What is wrong with the head commit's checks; empty when all are green. */
export function checkProblems(
  checks: CheckRun[],
  statuses: { context: string; state: string }[],
): string[] {
  // Label events re-run workflows as skipped, so a skipped run says nothing.
  const newest = new Map<string, CheckRun>();
  for (const run of checks) {
    if (run.conclusion === "skipped") continue;
    if ((newest.get(run.name)?.id ?? 0) < run.id) newest.set(run.name, run);
  }
  const problems: string[] = [];
  for (const name of REQUIRED_CHECKS) {
    if (!newest.has(name)) problems.push(`no result for the check "${name}"`);
  }
  for (const run of newest.values()) {
    if (run.status !== "completed") problems.push(`check "${run.name}" is still running`);
    else if (run.conclusion !== "success" && run.conclusion !== "neutral") {
      problems.push(`check "${run.name}" ended ${run.conclusion}`);
    }
  }
  for (const { context, state } of statuses) {
    if (state !== "success") problems.push(`commit status "${context}" is ${state}`);
  }
  return problems;
}

/** What the newest independent review says about this commit; null when it passes. */
export function reviewProblem(comments: string[], headSha: string): string | null {
  const newest = comments.filter((c) => c.startsWith(REVIEW_PREFIX)).at(-1);
  if (!newest) return "no independent review yet";
  const [, result, sha] =
    /^Auto-merge review: (pass|findings) at ([0-9a-f]{40})\b/.exec(newest) ?? [];
  if (sha !== headSha) return "the newest independent review is not for the head commit";
  return result === "pass" ? null : "the independent review has findings";
}

/** Reviewers whose newest approving or rejecting review asks for changes. */
export function changesRequestedBy(reviews: Review[]): string[] {
  const latest = new Map<string, string>();
  for (const { user, state } of reviews) {
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(state)) {
      latest.set(user?.login ?? "ghost", state);
    }
  }
  return [...latest].filter(([, state]) => state === "CHANGES_REQUESTED").map(([login]) => login);
}

export function judge(facts: Facts): Verdict {
  const { pull, ticket, mainRun } = facts;
  const owner: string[] = [];
  const notYet: string[] = [];

  if (pull.state !== "open") owner.push(`the pull request is ${pull.state}`);
  if (!pull.sameRepo) owner.push("the branch is in a fork");
  if (pull.base !== "main") owner.push(`it targets ${pull.base}, not main`);
  if (!pull.labels.includes("build-task")) owner.push("it has no build-task label");
  if (!ticket) {
    owner.push("the body does not close exactly one ticket");
  } else {
    if (ticket.state !== "open") owner.push("its ticket is closed");
    if (!ticket.labels.includes("auto-merge")) owner.push("its ticket has no auto-merge label");
    for (const label of ["needs-info", "needs-triage"]) {
      if (ticket.labels.includes(label)) owner.push(`its ticket is labelled ${label}`);
    }
    owner.push(...fileProblems(facts.files, facts.migrations, ticketAreas(ticket.body)));
  }

  if (pull.draft) notYet.push("it is a draft");
  for (const login of changesRequestedBy(facts.reviews)) {
    notYet.push(`${login} asked for changes`);
  }
  if (pull.mergeable === false) notYet.push("it conflicts with main");
  if (pull.mergeable === null) notYet.push("GitHub is still working out whether it can merge");
  if (facts.behindBy > 0) {
    notYet.push(`main has ${facts.behindBy} commit(s) the branch lacks; merge main into it`);
  }
  if (!mainRun || mainRun.headSha !== facts.mainSha || mainRun.status !== "completed") {
    notYet.push("main's CI run for its newest commit has not finished");
  } else if (mainRun.conclusion !== "success") {
    notYet.push(`main is not green (${mainRun.conclusion})`);
  }
  notYet.push(...checkProblems(facts.checks, facts.statuses));
  const review = reviewProblem(facts.comments, pull.headSha);
  if (review) notYet.push(review);

  const outcome = owner.length ? "owner" : notYet.length ? "not-yet" : "ready";
  return { outcome, owner, notYet };
}

function gh<T>(path: string, ...args: string[]): T {
  const out = execFileSync("gh", ["api", path, ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(out) as T;
}

/** Every page of a list, 100 at a time. */
function ghAll<T>(path: string, pick: (page: unknown) => T[] = (page) => page as T[]): T[] {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const items = pick(gh(`${path}?per_page=100&page=${page}`));
    all.push(...items);
    if (items.length < 100) return all;
  }
}

interface ApiPull {
  state: string;
  draft: boolean;
  body: string | null;
  mergeable: boolean | null;
  base: { ref: string };
  head: { sha: string; repo: { full_name: string } | null };
  labels: { name: string }[];
}
interface ApiRun {
  head_sha: string;
  status: string;
  conclusion: string | null;
}

function gather(number: number): Facts {
  const repo = `repos/${REPO}`;
  const pull = gh<ApiPull>(`${repo}/pulls/${number}`);
  const sha = pull.head.sha;
  const closes = closedIssues(pull.body);
  const ticket =
    closes.length === 1
      ? gh<{ state: string; body: string | null; labels: { name: string }[] }>(
          `${repo}/issues/${closes[0]}`,
        )
      : null;
  const files = ghAll<PullFile>(`${repo}/pulls/${number}/files`);
  const mainSha = gh<{ object: { sha: string } }>(`${repo}/git/ref/heads/main`).object.sha;
  const mainRun = gh<{ workflow_runs: ApiRun[] }>(
    `${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=1`,
  ).workflow_runs[0];
  return {
    pull: {
      state: pull.state,
      draft: pull.draft,
      body: pull.body,
      mergeable: pull.mergeable,
      base: pull.base.ref,
      headSha: sha,
      sameRepo: pull.head.repo?.full_name.toLowerCase() === REPO.toLowerCase(),
      labels: pull.labels.map((l) => l.name),
    },
    ticket: ticket && { ...ticket, labels: ticket.labels.map((l) => l.name) },
    files,
    migrations: files
      .filter((f) => f.filename.startsWith(MIGRATIONS) && f.filename.endsWith(".sql"))
      .filter((f) => f.status !== "removed")
      .map((f) => {
        const file = gh<{ content: string }>(`${repo}/contents/${f.filename}?ref=${sha}`);
        return { path: f.filename, sql: Buffer.from(file.content, "base64").toString("utf8") };
      }),
    checks: ghAll<CheckRun>(
      `${repo}/commits/${sha}/check-runs`,
      (page) => (page as { check_runs: CheckRun[] }).check_runs,
    ),
    statuses: gh<{ statuses: { context: string; state: string }[] }>(
      `${repo}/commits/${sha}/status?per_page=100`,
    ).statuses,
    reviews: ghAll<Review>(`${repo}/pulls/${number}/reviews`),
    comments: ghAll<{ body: string }>(`${repo}/issues/${number}/comments`).map((c) => c.body),
    behindBy: gh<{ behind_by: number }>(`${repo}/compare/main...${sha}`).behind_by,
    mainSha,
    mainRun: mainRun
      ? { headSha: mainRun.head_sha, status: mainRun.status, conclusion: mainRun.conclusion }
      : null,
  };
}

function main([command, arg]: string[]): void {
  const number = Number(arg);
  if ((command !== "check" && command !== "merge") || !Number.isInteger(number) || number < 1) {
    throw new Error("usage: node scripts/auto-merge.ts <check|merge> <pull request number>");
  }
  const facts = gather(number);
  const { outcome, owner, notYet } = judge(facts);
  for (const reason of owner) console.log(`Owner: ${reason}`);
  for (const reason of notYet) console.log(`Not yet: ${reason}`);
  if (outcome === "owner") {
    console.log(`Leave #${number} to the owner.`);
    process.exitCode = 3;
  } else if (outcome === "not-yet") {
    console.log(`#${number} cannot merge yet.`);
    process.exitCode = 2;
  } else if (command === "check") {
    console.log(`#${number} is ready to merge at ${facts.pull.headSha}.`);
  } else {
    // Pinned to the commit that was checked: GitHub refuses if anything was pushed since.
    const merged = gh<{ sha: string }>(
      `repos/${REPO}/pulls/${number}/merge`,
      ...["-X", "PUT", "-f", `sha=${facts.pull.headSha}`, "-f", "merge_method=merge"],
    );
    console.log(`Merged #${number} as ${merged.sha}.`);
  }
}

if (import.meta.main) main(process.argv.slice(2));
