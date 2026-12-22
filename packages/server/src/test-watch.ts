import {
  addGitHubConnection,
  type Database,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  watchRepo,
} from "@ashlog/core";
import { startFakeGitHub } from "@ashlog/core/github-fake";

/** Has a board watch repos, through a connection to a fake GitHub that reaches them. */
export async function watchRepos(db: Database, board: string, ...repos: string[]) {
  const github = await startFakeGitHub();
  try {
    for (const repo of repos) github.addRepo(repo);
    const token = "github_pat_11AAtests";
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    github.addToken(token, { login: "octo", expiresAt, repos });
    const ctx = { box: ephemeralSecretBox(), apiUrl: github.url };
    await addGitHubConnection(db, ctx, DEFAULT_PERSON, { token });
  } finally {
    await github.close();
  }
  for (const repo of repos) watchRepo(db, DEFAULT_PERSON, board, { repo });
}
