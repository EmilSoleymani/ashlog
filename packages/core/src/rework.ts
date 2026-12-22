// Reads what needs rework is computed from (CONTEXT.md: Needs rework; ADR
// 0007): the changes-requested reviews of a pull request. The poller refreshes
// them for open linked pull requests; pull-request-rows.ts compares them with
// the issue's last done hand-back, so nothing here ever marks an issue.
import { eq } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { pullRequests } from "./db/schema.ts";
import type { GitHubClient } from "./github.ts";
import { publishChange } from "./live.ts";
import { type ChangeRequest, changeRequestsOf, linkedIssueIds } from "./pull-request-rows.ts";

/** A review as GitHub returns it (the fields Ashlog reads). */
export interface GitHubReview {
  state: string;
  user?: { login: string } | null;
  body?: string | null;
  html_url: string;
  /** Missing on a pending review, which only its author sees. */
  submitted_at?: string;
}

/** Pages of 100 reviews read per pull request at most. */
const MAX_PAGES = 10;

/** The review states that replace the same reviewer's earlier verdict; a comment does not. */
const VERDICTS = new Set(["CHANGES_REQUESTED", "APPROVED", "DISMISSED"]);

/**
 * The change requests that stand, oldest first. A reviewer who later approved,
 * or whose review was dismissed, no longer asks for changes. GitHub lists
 * reviews oldest first and keeps one at changes requested whatever is pushed.
 */
export function standingChangeRequests(reviews: GitHubReview[]): ChangeRequest[] {
  const verdicts = reviews.filter((r) => VERDICTS.has(r.state) && r.submitted_at);
  return verdicts
    .filter((review, i) => {
      if (review.state !== "CHANGES_REQUESTED") return false;
      const login = review.user?.login;
      return !(
        login &&
        verdicts
          .slice(i + 1)
          .some((later) => later.user?.login === login && later.state !== "CHANGES_REQUESTED")
      );
    })
    .map((r) => ({
      url: r.html_url,
      author: r.user?.login ?? null,
      body: r.body ?? "",
      submittedAt: new Date(r.submitted_at as string).toISOString(),
    }))
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
}

const reviewsPath = (repo: string, number: number) => `/repos/${repo}/pulls/${number}/reviews`;

/**
 * Asks GitHub for a pull request's standing change requests. `pollInterval` is
 * the longest wait, in seconds, GitHub asked for between polls.
 */
export async function fetchChangeRequests(
  client: GitHubClient,
  repo: string,
  number: number,
): Promise<{ changeRequests: ChangeRequest[]; pollInterval: number }> {
  let pollInterval = 0;
  const reviews: GitHubReview[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await client.get<GitHubReview[]>(
      `${reviewsPath(repo, number)}?per_page=100&page=${page}`,
    );
    pollInterval = Math.max(pollInterval, Number(res.headers.get("x-poll-interval")) || 0);
    reviews.push(...res.data);
    if (res.data.length < 100) break;
  }
  return { changeRequests: standingChangeRequests(reviews), pollInterval };
}

/** Drops the client's held reviews of the repo's pull requests that are no longer polled. */
export function forgetOldReviews(client: GitHubClient, repo: string, numbers: number[]): void {
  const current = numbers.map((number) => `${reviewsPath(repo, number)}?`);
  client.forget(
    (path) =>
      path.startsWith(`/repos/${repo}/pulls/`) &&
      path.includes("/reviews?") &&
      !current.some((c) => path.startsWith(c)),
  );
}

/**
 * Stores a pull request's change requests and, when they changed, announces its
 * linked issues so open pages refetch.
 */
export function storeChangeRequests(
  db: Database,
  pullRequestId: number,
  changeRequests: ChangeRequest[],
): boolean {
  return db.transaction(() => {
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, pullRequestId)).get();
    if (!row) return false;
    if (JSON.stringify(changeRequestsOf(row)) === JSON.stringify(changeRequests)) return false;
    db.update(pullRequests)
      .set({
        changesRequested: JSON.stringify(changeRequests),
        changesRequestedAt: changeRequests.at(-1)?.submittedAt ?? null,
      })
      .where(eq(pullRequests.id, pullRequestId))
      .run();
    for (const issueId of linkedIssueIds(db, pullRequestId)) {
      publishChange(db, { event: "issue.changed", boardId: null, issueId });
    }
    return true;
  });
}
