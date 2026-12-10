import { and, asc, eq } from "drizzle-orm";
import { recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { columns, issues, type STATUS_CATEGORIES } from "./db/schema.ts";
import { AshlogError, issueClosed } from "./errors.ts";
import { type Claim, edgeRank, getIssue, type Issue, isClosed } from "./issues.ts";

type Category = (typeof STATUS_CATEGORIES)[number];

// Claims (CONTEXT.md: Claim, Send-back; ADR 0003). A person claims any open
// issue with claim issue: they may hold many and theirs never expire. They may
// take over an agent's claim, release their own and release an agent's, which
// is a send-back. Agents get their claim through claim next only.

/** What activity records of a claim: who, and the run for an agent. */
const claimChange = (claim: Claim | null) =>
  claim && { kind: claim.kind, id: claim.id, runId: claim.runId };

const claimText = (claim: Claim) =>
  claim.kind === "agent" ? `agent ${claim.id} (run ${claim.runId})` : `person ${claim.id}`;

function requirePerson(actor: Actor, what: string): void {
  if (checkActor(actor).kind !== "person") {
    throw new AshlogError(
      "person_only",
      `Only a person can ${what}.`,
      "An agent gets work with claim next and ends its claim with a hand back.",
    );
  }
}

/** The board's first column (left to right) of a status category. */
function firstColumn(db: Database, issue: Issue, category: Category): number {
  const board = getBoardRow(db, issue.boardKey);
  const column = db
    .select({ id: columns.id })
    .from(columns)
    .where(and(eq(columns.boardId, board.id), eq(columns.category, category)))
    .orderBy(asc(columns.position))
    .get();
  if (!column) {
    throw new AshlogError(
      "column_category_required",
      `Board ${board.key} has no ${category.replace("_", " ")} column.`,
      `Add one with POST /boards/${board.key}/columns.`,
    );
  }
  return column.id;
}

/** The column and rank an issue lands on in a category: where it is if already there, else the top of the first. */
export function placeIn(db: Database, issue: Issue, category: Category) {
  if (issue.statusCategory === category) return { columnId: issue.columnId, rank: issue.rank };
  const columnId = firstColumn(db, issue, category);
  return { columnId, rank: edgeRank(db, columnId, "top", issue.id) };
}

/** What activity records of a claim change: the claim, and the column, status, rank or readiness it moved. */
export function claimChanges(before: Issue, after: Issue) {
  const out: Record<string, { from: unknown; to: unknown }> = {
    claim: { from: claimChange(before.claim), to: claimChange(after.claim) },
  };
  for (const field of ["columnId", "status", "rank", "readiness"] as const) {
    if (before[field] !== after[field]) out[field] = { from: before[field], to: after[field] };
  }
  return out;
}

/**
 * A person claims an open issue, or takes over an agent's claim on it. The
 * issue moves to the board's first In progress column unless it already sits in
 * one. Claiming an issue the person already holds changes nothing.
 */
export function claimIssue(db: Database, actor: Actor, ref: string | number, now = new Date()) {
  requirePerson(actor, "claim an issue");
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    const held = issue.claim;
    if (held?.kind === "person" && held.id === actor.id) return issue;
    if (held?.kind === "person") {
      throw new AshlogError(
        "issue_claimed",
        `Issue ${issue.key} is claimed by ${claimText(held)} since ${held.since}.`,
        "A person's claim is theirs to release; only an agent's claim can be taken over.",
      );
    }
    if (isClosed(issue)) {
      throw issueClosed(
        `Issue ${issue.key} is closed (${issue.status}), so it cannot be claimed.`,
        "Move it to an open column first if it needs more work.",
      );
    }
    const at = now.toISOString();
    const place = placeIn(db, issue, "in_progress");
    db.update(issues)
      .set({
        ...place,
        claimActorKind: "person",
        claimActorId: actor.id,
        claimRunId: null,
        claimedAt: at,
        version: issue.version + 1,
        updatedAt: at,
      })
      .where(eq(issues.id, issue.id))
      .run();
    const claimed = getIssue(db, issue.id);
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      action: "issue.claimed",
      changes: claimChanges(issue, claimed),
      at,
    });
    return claimed;
  });
}

/**
 * Ends a claim without the work done (CONTEXT.md: Send-back): the issue returns
 * to the top of the board's first Todo column, and the second send-back in a row
 * drops its readiness to Needs triage and starts the count again. Call it inside
 * the write's transaction; gave-up hand-backs, end run and expiry use it too.
 * `extra` adds changes to its activity, such as why it happened.
 */
export function sendBack(
  db: Database,
  actor: Actor,
  issue: Issue,
  at: string,
  extra: Record<string, { from: unknown; to: unknown }> = {},
): Issue {
  const row = db
    .select({ sendBacks: issues.sendBacks })
    .from(issues)
    .where(eq(issues.id, issue.id))
    .get();
  const count = (row?.sendBacks ?? 0) + 1;
  const drop = count >= 2;
  db.update(issues)
    .set({
      ...placeIn(db, issue, "todo"),
      claimActorKind: null,
      claimActorId: null,
      claimRunId: null,
      claimedAt: null,
      sendBacks: drop ? 0 : count,
      readiness: drop ? "needs_triage" : issue.readiness,
      version: issue.version + 1,
      updatedAt: at,
    })
    .where(eq(issues.id, issue.id))
    .run();
  const sent = getIssue(db, issue.id);
  recordActivity(db, actor, {
    boardId: getBoardRow(db, issue.boardKey).id,
    issueId: issue.id,
    action: "issue.sent_back",
    changes: { ...extra, ...claimChanges(issue, sent) },
    at,
  });
  return sent;
}

/**
 * A person releases a claim. Their own claim just ends and the issue stays
 * where it is; releasing an agent's claim is a send-back. Another person's
 * claim is theirs to release.
 */
export function releaseIssue(db: Database, actor: Actor, ref: string | number, now = new Date()) {
  requirePerson(actor, "release a claim");
  return db.transaction(() => {
    const issue = getIssue(db, ref);
    const held = issue.claim;
    if (!held) {
      throw new AshlogError(
        "issue_not_claimed",
        `Issue ${issue.key} is not claimed.`,
        `Claim it with POST /issues/${issue.key}/claim.`,
      );
    }
    const at = now.toISOString();
    if (held.kind === "agent") return sendBack(db, actor, issue, at);
    if (held.id !== actor.id) {
      throw new AshlogError(
        "issue_claimed",
        `Issue ${issue.key} is claimed by ${claimText(held)}, not by you.`,
        "A person's claim is theirs to release.",
      );
    }
    db.update(issues)
      .set({
        claimActorKind: null,
        claimActorId: null,
        claimRunId: null,
        claimedAt: null,
        version: issue.version + 1,
        updatedAt: at,
      })
      .where(eq(issues.id, issue.id))
      .run();
    const released = getIssue(db, issue.id);
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      action: "issue.released",
      changes: claimChanges(issue, released),
      at,
    });
    return released;
  });
}
