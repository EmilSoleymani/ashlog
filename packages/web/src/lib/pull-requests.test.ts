import { describe, expect, it } from "vitest";
import { type CiState, type LinkedPullRequest, summarize } from "./pull-requests.ts";

const pull = (fields: Partial<LinkedPullRequest>, ci?: CiState, statusesOnly = false) =>
  ({
    repo: "octo/game",
    number: 1,
    state: "open",
    reviewDecision: null,
    notSyncedSince: null,
    ci: ci ? { state: ci, failing: [], statusesOnly } : null,
    ...fields,
  }) as LinkedPullRequest;

describe("the pull request badge", () => {
  it("takes the worst CI of the open pull requests", () => {
    const states = (...ci: CiState[]) => summarize(ci.map((s) => pull({}, s))).ci;
    expect(states("passing", "failing", "pending")).toBe("failing");
    expect(states("passing", "pending")).toBe("pending");
    expect(states("none", "passing")).toBe("passing");
    expect(states("none")).toBe("none");
    expect(states()).toBeNull();
  });

  it("lets a merged or closed pull request count but never colour it", () => {
    const done = [pull({ state: "merged" }, "failing", true), pull({ state: "closed" }, "pending")];
    expect(summarize(done)).toMatchObject({ count: 2, ci: null, statusesOnly: false });
    expect(summarize([...done, pull({ state: "draft" }, "passing")]).ci).toBe("passing");
  });

  it("names each one's state, review, CI and what is missing", () => {
    const summary = summarize([
      pull({ reviewDecision: "changes_requested" }, "failing", true),
      pull({ number: 2, state: "merged", notSyncedSince: "2027-01-01T00:00:00Z" }, "passing"),
      pull({ number: 3, state: null }),
    ]);
    expect(summary).toMatchObject({ statusesOnly: true, notSynced: true });
    expect(summary.lines).toEqual([
      "octo/game#1, open, changes requested, CI failing, statuses only",
      "octo/game#2, merged, not synced",
      "octo/game#3, not seen on GitHub yet",
    ]);
  });
});
