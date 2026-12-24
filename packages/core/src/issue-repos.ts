// Setting an issue's own repos (CONTEXT.md: Repos, ADR 0006). Only people set
// them, and Ashlog as GitHub on a CI failure issue (ADR 0016); agents read them
// on the issue and get them with claim next. Only the board's watched repos can
// be added, but a repo already on the issue may stay after the board stops
// watching it. An empty list clears the issue's own, so it inherits again.
import { eq } from "drizzle-orm";
import { z } from "zod";
import { recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { issueRepos, issues, watchedRepos } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import { ownReposByIssue } from "./issue-repo-rows.ts";
import type { Issue } from "./issues.ts";

export const REPOS_MAX = 20;
const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** An issue's own repos, owner/name each; an empty list clears them so it inherits. */
export const IssueReposInputSchema = z
  .array(z.string().trim().regex(REPO, "each repo must be owner/name"))
  .max(REPOS_MAX);

/**
 * Replaces an issue's own repos, inside the caller's transaction. Repos are
 * matched to the board's watched repos ignoring case and stored as the board
 * spells them; duplicates are dropped. Returns whether anything changed.
 */
export function setIssueRepos(
  db: Database,
  actor: Actor,
  issue: Issue,
  input: string[],
  at: string,
): boolean {
  if (checkActor(actor).kind === "agent") {
    throw new AshlogError(
      "person_only",
      "Only a person can set an issue's repos.",
      "Agents read them on the issue and get them with claim next; ask a person to change them.",
    );
  }
  const board = getBoardRow(db, issue.boardKey);
  const before = ownReposByIssue(db, [issue.id]).get(issue.id) ?? [];
  const known = new Map<string, string>();
  for (const repo of before) known.set(repo.toLowerCase(), repo);
  for (const { repo } of db
    .select({ repo: watchedRepos.repo })
    .from(watchedRepos)
    .where(eq(watchedRepos.boardId, board.id))
    .all()) {
    known.set(repo.toLowerCase(), repo);
  }
  const next: string[] = [];
  for (const name of input) {
    const repo = known.get(name.toLowerCase());
    if (!repo) {
      throw new AshlogError(
        "repo_not_watched",
        `Board ${board.key} does not watch ${name}.`,
        `Pick from the board's watched repos (GET /boards/${board.key}/repos), or watch it in board settings first.`,
      );
    }
    if (!next.includes(repo)) next.push(repo);
  }
  if (next.length === before.length && next.every((r, i) => r === before[i])) return false;
  db.delete(issueRepos).where(eq(issueRepos.issueId, issue.id)).run();
  if (next.length > 0) {
    db.insert(issueRepos)
      .values(next.map((repo, position) => ({ issueId: issue.id, repo, position })))
      .run();
  }
  const current = db
    .select({ version: issues.version })
    .from(issues)
    .where(eq(issues.id, issue.id))
    .get();
  db.update(issues)
    .set({ version: (current?.version ?? issue.version) + 1, updatedAt: at })
    .where(eq(issues.id, issue.id))
    .run();
  recordActivity(db, actor, {
    boardId: board.id,
    issueId: issue.id,
    action: "issue.updated",
    changes: { repos: { from: before, to: next } },
    at,
  });
  return true;
}
