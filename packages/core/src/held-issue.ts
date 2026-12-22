import { and, eq } from "drizzle-orm";
import { type Actor, checkActor } from "./actors.ts";
import type { Database } from "./db/index.ts";
import { issues } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import { getIssue, type Issue } from "./issues.ts";

// The held-issue limit (CONTEXT.md: Held issue, ADR 0010): an agent may change
// only the issue its run holds, the sub-issues its run creates under it,
// blocked-by links that involve it and epic notes on its epic. It may comment
// anywhere. Ready for agent and model tier it may set only on its own
// sub-issues (ADR 0003, ADR 0008). Every write calls checkWrite, which lets a
// person through and holds an agent to this; a test makes sure none skips it.

/** What a write changes, as checkWrite needs to know it. */
export type WriteTarget =
  /** An issue's fields, column, labels, board or archived state. */
  | { kind: "issue"; issue: Issue; setsReadinessOrTier?: boolean }
  /** An issue's parent: changes the issue, and puts it under `parent`. */
  | { kind: "parent"; issue: Issue; parent: Issue | null }
  /** A new issue, under `parent` or at the top level. */
  | { kind: "new_issue"; parent: Issue | null }
  /** A blocked-by link between two issues. */
  | { kind: "link"; issue: Issue; blocker: Issue }
  /** A note on an epic. */
  | { kind: "epic_note"; epic: Issue }
  /** A comment, which an agent may make on any issue. */
  | { kind: "comment" }
  /** Anything else: boards, columns, labels themselves. */
  | { kind: "other"; what: string };

const COMMENT_HINT = "Leave a comment on it instead (POST /issues/{ref}/comments).";

function refuse(message: string, hint: string): never {
  throw new AshlogError("outside_held_issue", message, hint);
}

/** The issue the agent's run holds, or null when it holds none. */
function heldIssue(db: Database, actor: Actor): Issue | null {
  if (actor.runId === undefined) return null;
  const row = db
    .select({ id: issues.id })
    .from(issues)
    .where(
      and(
        eq(issues.claimRunId, actor.runId),
        eq(issues.claimActorKind, "agent"),
        eq(issues.claimActorId, actor.id),
      ),
    )
    .get();
  return row ? getIssue(db, row.id) : null;
}

/** A sub-issue the run created somewhere under its held issue. */
function isOwnSubIssue(db: Database, actor: Actor, held: Issue, issue: Issue): boolean {
  if (issue.id === held.id) return false;
  const row = db
    .select({ createdRunId: issues.createdRunId })
    .from(issues)
    .where(eq(issues.id, issue.id))
    .get();
  if (row?.createdRunId !== actor.runId) return false;
  const parent = issue.parentKey === null ? null : getIssue(db, issue.parentKey);
  return parent !== null && (parent.id === held.id || parent.parentKey === held.key);
}

/** The epic of the held issue: itself if it is one, else its nearest epic ancestor. */
function epicOf(db: Database, held: Issue): Issue | null {
  let issue: Issue | null = held;
  while (issue && issue.type !== "epic") {
    issue = issue.parentKey === null ? null : getIssue(db, issue.parentKey);
  }
  return issue;
}

/**
 * The check every write makes before it changes anything. A person passes, and
 * so does GitHub itself, which only the poller acts as and no token can be. An
 * agent is held to its run's held issue; anything else fails with
 * outside_held_issue.
 */
export function checkWrite(db: Database, actor: Actor, target: WriteTarget): void {
  if (checkActor(actor).kind !== "agent" || target.kind === "comment") return;
  const held = heldIssue(db, actor);
  if (!held) {
    refuse(
      "Your run holds no issue, so it may only comment.",
      "Claim one with claim_next (POST /runs/claim-next), then change that issue.",
    );
  }
  const writable = (issue: Issue) => issue.id === held.id || isOwnSubIssue(db, actor, held, issue);
  const outside = (issue: Issue): never =>
    refuse(
      `${issue.key} is not your held issue ${held.key} or a sub-issue your run created under it.`,
      COMMENT_HINT.replace("{ref}", issue.key),
    );
  switch (target.kind) {
    case "issue":
      if (!writable(target.issue)) outside(target.issue);
      if (target.setsReadinessOrTier && !isOwnSubIssue(db, actor, held, target.issue)) {
        refuse(
          `An agent sets readiness and model tier only on sub-issues its run created under its held issue, and ${target.issue.key} is not one.`,
          `Change the other fields, or leave a comment for a person on ${target.issue.key}.`,
        );
      }
      return;
    case "parent":
      if (!writable(target.issue)) outside(target.issue);
      // A sub-issue must stay under the held issue; the held issue itself may move.
      if (target.issue.id !== held.id && (!target.parent || !writable(target.parent))) {
        refuse(
          `${target.issue.key} must stay under your held issue ${held.key}.`,
          `Set its parent to ${held.key} or one of your sub-issues under it.`,
        );
      }
      return;
    case "new_issue":
      if (!target.parent || !writable(target.parent)) {
        refuse(
          `An agent creates issues only under its held issue ${held.key}.`,
          `Send parent: "${held.key}" (or one of your sub-issues under it).`,
        );
      }
      return;
    case "link":
      if (target.issue.id !== held.id && target.blocker.id !== held.id) {
        refuse(
          `The link between ${target.issue.key} and ${target.blocker.key} does not involve your held issue ${held.key}.`,
          COMMENT_HINT.replace("{ref}", target.issue.key),
        );
      }
      return;
    case "epic_note": {
      const epic = epicOf(db, held);
      if (epic?.id !== target.epic.id) {
        refuse(
          `${target.epic.key} is not the epic of your held issue ${held.key}.`,
          epic
            ? `Add notes to ${epic.key}, or comment on ${target.epic.key}.`
            : COMMENT_HINT.replace("{ref}", target.epic.key),
        );
      }
      return;
    }
    case "other":
      refuse(`An agent cannot ${target.what}.`, "Ask a person, or leave a comment on your issue.");
  }
}
