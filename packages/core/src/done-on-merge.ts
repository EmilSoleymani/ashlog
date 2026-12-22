// Done on merge (CONTEXT.md: Done on merge; ADR 0007). GitHub moves an issue
// from In review to its board's first Done column once every linked pull request
// is closed and at least one was merged; a removed link no longer counts. It is
// asked when a linked pull request opens, closes, merges, gets linked or is
// unlinked, and after a done hand-back, whose pull requests may all be merged
// already. Never on a person's own move, so an issue they put back into In
// review stays there until its pull requests change again.
import { and, eq, isNull } from "drizzle-orm";
import { diff, recordActivity } from "./activity.ts";
import { GITHUB_ACTOR } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { placeIn } from "./claims.ts";
import type { Database } from "./db/index.ts";
import { issues, pullRequestLinks, pullRequests } from "./db/schema.ts";
import { getIssue } from "./issues.ts";

/** Every linked pull request is closed and at least one merged; one not yet synced counts as open. */
function allClosedOneMerged(db: Database, issueId: number): boolean {
  const states = db
    .select({ state: pullRequests.state })
    .from(pullRequestLinks)
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestLinks.pullRequestId))
    .where(and(eq(pullRequestLinks.issueId, issueId), isNull(pullRequestLinks.removedAt)))
    .all()
    .map((r) => r.state);
  return states.includes("merged") && states.every((s) => s === "merged" || s === "closed");
}

/**
 * Moves the issue to the top of its board's first Done column if the rule holds,
 * as GitHub; says whether it did. Call it inside the write's transaction.
 * `pullRequestId` is the pull request whose change led here, for activity.
 */
export function moveDoneOnMerge(
  db: Database,
  issueId: number,
  at: string,
  pullRequestId?: number,
): boolean {
  const issue = getIssue(db, issueId);
  const board = getBoardRow(db, issue.boardKey);
  // A run that still holds its claim may have more pull requests to open.
  if (!board.doneOnMerge || issue.statusCategory !== "in_review" || issue.claim?.kind === "agent") {
    return false;
  }
  if (!allClosedOneMerged(db, issueId)) return false;
  db.update(issues)
    .set({ ...placeIn(db, issue, "done"), version: issue.version + 1, updatedAt: at })
    .where(eq(issues.id, issueId))
    .run();
  recordActivity(db, GITHUB_ACTOR, {
    boardId: board.id,
    issueId,
    ...(pullRequestId === undefined ? {} : { pullRequestId }),
    action: "issue.moved",
    changes: diff(issue, getIssue(db, issueId), ["columnId", "status", "rank"]),
    at,
  });
  return true;
}
