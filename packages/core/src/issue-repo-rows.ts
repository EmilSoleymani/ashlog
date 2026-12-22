// An issue's effective repos (CONTEXT.md: Repos, ADR 0006): its own list, else
// its nearest ancestor's (the hierarchy is at most three levels), else the
// board's default repo. A repo the board no longer watches stays on the list,
// marked unwatched. Kept apart from issue-repos.ts so issues.ts can read it.
import { asc, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db/index.ts";
import { issueRepos, issues, watchedRepos } from "./db/schema.ts";

/** Where an issue's effective repos come from; none when the board watches no repos. */
export const REPOS_SOURCES = ["set", "inherited", "board_default", "none"] as const;
export type ReposSource = (typeof REPOS_SOURCES)[number];

export const IssueRepoSchema = z.object({
  /** owner/name, spelled as the board watched it. */
  repo: z.string(),
  /** False once the board stops watching it; it stays on the issue. */
  watched: z.boolean(),
});
export type IssueRepo = z.infer<typeof IssueRepoSchema>;

export interface EffectiveRepos {
  repos: IssueRepo[];
  reposSource: ReposSource;
}

type Node = { id: number; parentId: number | null; boardId: number };

/** Each issue's own repos, in the order set, keyed by issue id. */
export function ownReposByIssue(db: Database, issueIds: number[]): Map<number, string[]> {
  const byIssue = new Map<number, string[]>();
  if (issueIds.length === 0) return byIssue;
  const rows = db
    .select({ issueId: issueRepos.issueId, repo: issueRepos.repo })
    .from(issueRepos)
    .where(inArray(issueRepos.issueId, issueIds))
    .orderBy(asc(issueRepos.position))
    .all();
  for (const { issueId, repo } of rows)
    byIssue.set(issueId, [...(byIssue.get(issueId) ?? []), repo]);
  return byIssue;
}

/** The effective repos of each issue, keyed by issue id. */
export function reposByIssue(db: Database, issueIds: number[]): Map<number, EffectiveRepos> {
  const result = new Map<number, EffectiveRepos>();
  if (issueIds.length === 0) return result;
  const nodes = new Map<number, Node>();
  let wanted = [...new Set(issueIds)];
  // Two rounds load parents and grandparents; a third finds nothing new.
  for (let round = 0; round < 3 && wanted.length > 0; round++) {
    const rows = db
      .select({ id: issues.id, parentId: issues.parentId, boardId: issues.boardId })
      .from(issues)
      .where(inArray(issues.id, wanted))
      .all();
    for (const row of rows) nodes.set(row.id, row);
    wanted = rows.flatMap((r) =>
      r.parentId !== null && !nodes.has(r.parentId) ? [r.parentId] : [],
    );
  }
  const own = ownReposByIssue(db, [...nodes.keys()]);
  const boardIds = [...new Set([...nodes.values()].map((n) => n.boardId))];
  const watched = new Map<number, { names: Set<string>; default: string | null }>();
  for (const row of db
    .select()
    .from(watchedRepos)
    .where(inArray(watchedRepos.boardId, boardIds))
    .all()) {
    const board = watched.get(row.boardId) ?? { names: new Set(), default: null };
    board.names.add(row.repo.toLowerCase());
    if (row.isDefault) board.default = row.repo;
    watched.set(row.boardId, board);
  }
  for (const id of issueIds) {
    const node = nodes.get(id);
    if (!node) continue;
    const board = watched.get(node.boardId);
    const mark = (repo: string): IssueRepo => ({
      repo,
      watched: board?.names.has(repo.toLowerCase()) ?? false,
    });
    let at: Node | undefined = node;
    let found: EffectiveRepos | undefined;
    while (at && !found) {
      const list = own.get(at.id);
      if (list?.length) {
        found = { repos: list.map(mark), reposSource: at.id === id ? "set" : "inherited" };
      }
      at = at.parentId === null ? undefined : nodes.get(at.parentId);
    }
    result.set(
      id,
      found ??
        (board?.default
          ? { repos: [mark(board.default)], reposSource: "board_default" }
          : { repos: [], reposSource: "none" }),
    );
  }
  return result;
}
