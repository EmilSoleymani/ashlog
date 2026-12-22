import type { IssueDetail } from "./queries.ts";

export type LinkedPullRequest = IssueDetail["linkedPullRequests"][number];
export type CiState = NonNullable<LinkedPullRequest["ci"]>["state"];

export const PULL_REQUEST_STATE: Record<NonNullable<LinkedPullRequest["state"]>, string> = {
  draft: "Draft",
  open: "Open",
  merged: "Merged",
  closed: "Closed",
};

export const REVIEW_LABEL: Record<NonNullable<LinkedPullRequest["reviewDecision"]>, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
};

export const CI_LABEL: Record<CiState, string> = {
  failing: "CI failing",
  pending: "CI pending",
  passing: "CI passing",
  none: "No CI",
};

/** Why a rollup leaves check runs out (ADR 0006). */
export const STATUSES_ONLY =
  "Commit statuses only: a fine-grained token can't read check runs, so GitHub Actions results are left out.";

export const isOpen = (pull: LinkedPullRequest) => pull.state === "open" || pull.state === "draft";

/** The name a pull request goes by: `owner/name#12`. */
export const pullRequestName = (pull: LinkedPullRequest) => `${pull.repo}#${pull.number}`;

export interface PullRequestSummary {
  count: number;
  /** The worst CI among the open ones (failing, pending, passing, none); null when none tells. */
  ci: CiState | null;
  statusesOnly: boolean;
  /** Some pull request is no longer synced. */
  notSynced: boolean;
  /** One line per pull request, for the badge's tooltip. */
  lines: string[];
}

const WORST: CiState[] = ["failing", "pending", "passing", "none"];

/**
 * What a card's or row's one badge says of all an issue's pull requests. Only
 * open ones colour it: the last CI of a merged or closed one asks for nothing.
 */
export function summarize(pulls: LinkedPullRequest[]): PullRequestSummary {
  const open = pulls.filter(isOpen);
  const states = open.flatMap((p) => (p.ci ? [p.ci.state] : []));
  return {
    count: pulls.length,
    ci: WORST.find((s) => states.includes(s)) ?? null,
    statusesOnly: open.some((p) => p.ci?.statusesOnly),
    notSynced: pulls.some((p) => p.notSyncedSince !== null),
    lines: pulls.map((p) =>
      [
        pullRequestName(p),
        p.state ? PULL_REQUEST_STATE[p.state].toLowerCase() : "not seen on GitHub yet",
        ...(isOpen(p) && p.reviewDecision ? [REVIEW_LABEL[p.reviewDecision].toLowerCase()] : []),
        ...(isOpen(p) && p.ci ? [CI_LABEL[p.ci.state]] : []),
        ...(isOpen(p) && p.ci?.statusesOnly ? ["statuses only"] : []),
        ...(p.notSyncedSince ? ["not synced"] : []),
      ].join(", "),
    ),
  };
}
