// The CI rollup of a pull request (ADR 0006, 0007): the check runs and commit
// statuses of its head commit combined into one state, with the names that
// fail. A fine-grained token can't read check runs, so through one the rollup
// comes from commit statuses only and says so. The poller refreshes it for open
// linked pull requests; it is stored with the commit it describes, so a new head
// never shows the old one's result.
import { eq } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { pullRequests } from "./db/schema.ts";
import type { GitHubClient } from "./github.ts";
import { isAshlogStatus } from "./github-write-back.ts";
import { publishChange } from "./live.ts";
import { type CiRollup, ciRollupOf, linkedIssueIds } from "./pull-request-rows.ts";

/** A check run as GitHub returns it (the fields Ashlog reads). */
export interface GitHubCheckRun {
  name: string;
  status: string;
  conclusion?: string | null;
  html_url?: string | null;
  /** The App that made it; a GitHub Actions job's is `github-actions`. */
  app?: { slug: string } | null;
  /** The run's suite: for GitHub Actions, one workflow run. */
  check_suite?: { id: number } | null;
}

/** A commit status as GitHub's combined status returns it: the newest of its context. */
export interface GitHubStatus {
  context: string;
  state: string;
  target_url?: string | null;
}

/** Pages of 100 check runs, and of 100 statuses, read per commit at most. */
const MAX_PAGES = 10;

const PASSING = new Set(["success", "neutral", "skipped"]);
const FAILING = new Set([
  "failure",
  "error",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
]);

type Outcome = "passing" | "failing" | "pending";

/** Anything GitHub has not settled, a stale check run included, is pending. */
export function outcomeOf(result: string | null | undefined): Outcome {
  if (PASSING.has(result ?? "")) return "passing";
  return FAILING.has(result ?? "") ? "failing" : "pending";
}

/** Combines a commit's results: one failing makes it failing, else one pending makes it pending. */
export function combineCi(
  checkRuns: GitHubCheckRun[],
  statuses: GitHubStatus[],
): Pick<CiRollup, "state" | "failing"> {
  const results = [
    ...checkRuns.map((run) => ({
      name: run.name,
      outcome: outcomeOf(run.status === "completed" ? run.conclusion : null),
    })),
    ...statuses.map((s) => ({ name: s.context, outcome: outcomeOf(s.state) })),
  ];
  const failing = results.filter((r) => r.outcome === "failing").map((r) => r.name);
  const state = failing.length
    ? "failing"
    : results.some((r) => r.outcome === "pending")
      ? "pending"
      : results.length
        ? "passing"
        : "none";
  return { state, failing: [...new Set(failing)].sort() };
}

const commitPath = (repo: string, sha: string) => `/repos/${repo}/commits/${sha}/`;

/**
 * Asks GitHub for the CI of a commit. `pollInterval` is the longest wait, in
 * seconds, GitHub asked for between polls.
 */
export async function fetchCiRollup(
  client: GitHubClient,
  repo: string,
  sha: string,
  statusesOnly: boolean,
): Promise<{ rollup: CiRollup; pollInterval: number }> {
  let pollInterval = 0;
  async function all<Page, Item>(what: string, pick: (page: Page) => Item[]): Promise<Item[]> {
    const items: Item[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await client.get<Page>(
        `${commitPath(repo, sha)}${what}?per_page=100&page=${page}`,
      );
      pollInterval = Math.max(pollInterval, Number(res.headers.get("x-poll-interval")) || 0);
      const found = pick(res.data);
      items.push(...found);
      if (found.length < 100) break;
    }
    return items;
  }
  const checkRuns = statusesOnly
    ? []
    : await all("check-runs", (page: { check_runs: GitHubCheckRun[] }) => page.check_runs);
  const statuses = (
    await all("status", (page: { statuses: GitHubStatus[] }) => page.statuses)
  ).filter((s) => !isAshlogStatus(s.context)); // Write-back's own statuses are not CI.
  return { rollup: { ...combineCi(checkRuns, statuses), statusesOnly }, pollInterval };
}

/** Drops the client's held answers for the repo's commits (or refs) that are no longer polled. */
export function forgetOldCommits(client: GitHubClient, repo: string, shas: string[]): void {
  const current = shas.map((sha) => commitPath(repo, sha));
  client.forget(
    (path) =>
      path.startsWith(`/repos/${repo}/commits/`) && !current.some((c) => path.startsWith(c)),
  );
}

/**
 * Stores a commit's rollup on its pull request and, when it changed, announces
 * its linked issues so open pages refetch. CI comes and goes with every push, so
 * it makes no activity.
 */
export function storeCiRollup(
  db: Database,
  pullRequestId: number,
  sha: string,
  rollup: CiRollup,
): boolean {
  return db.transaction(() => {
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, pullRequestId)).get();
    if (!row) return false;
    const before = row.ciSha === sha ? ciRollupOf(row) : null;
    if (JSON.stringify(before) === JSON.stringify(rollup)) return false;
    db.update(pullRequests)
      .set({
        ciSha: sha,
        ciState: rollup.state,
        ciFailing: JSON.stringify(rollup.failing),
        ciStatusesOnly: rollup.statusesOnly,
      })
      .where(eq(pullRequests.id, pullRequestId))
      .run();
    for (const issueId of linkedIssueIds(db, pullRequestId)) {
      publishChange(db, { event: "issue.changed", boardId: null, issueId });
    }
    return true;
  });
}
