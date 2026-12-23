import type { FakeGitHub } from "../packages/core/src/github-fake.ts";
import type { Ashlog, SeededBoard } from "./fixtures.ts";

// Merged pull requests for done on merge (#203), shared by the e2e test and the
// proof spec.

const DAY = 24 * 60 * 60 * 1000;

/** How long a merge on a newly watched repo may take to show: the poller looks every 10 seconds. */
export const POLLED = { timeout: 25_000 };

/** Moves the board's first two issues to In review and connects two repos it does not watch yet. */
export async function reviewBoard(ashlog: Ashlog, github: FakeGitHub, board: SeededBoard) {
  const owner = `merge-${board.key.toLowerCase()}`;
  const repos = [`${owner}/game`, `${owner}/site`] as const;
  for (const repo of repos) github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [...repos],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  const { columns } = await ashlog.api<{ columns: { id: number; category: string }[] }>(
    "GET",
    `/boards/${board.key}/columns`,
  );
  const columnId = columns.find((c) => c.category === "in_review")?.id;
  const [first, second] = board.issues as [string, string, string];
  for (const key of [first, second]) await ashlog.api("POST", `/issues/${key}/move`, { columnId });
  /**
   * Merges a pull request naming the issue on a repo the board does not watch
   * yet, then watches it: the server polls a new repo within seconds, not a minute.
   */
  const mergeOn = async (repo: string, key: string) => {
    github.addPull(repo, {
      number: 1,
      state: "closed",
      title: `${key} Ship it`,
      head: { ref: `${key}-ship`, sha: "abc" },
      merged_at: new Date().toISOString(),
    });
    await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  };
  return { repos, first, second, mergeOn };
}
