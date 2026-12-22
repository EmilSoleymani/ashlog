import { expect, test } from "./fixtures.ts";

// Issue repos (#200): an issue shows the board's default repo, gets its own
// list in the issue view, its children inherit it, and a repo the board stops
// watching stays on the issue marked unwatched.

const DAY = 24 * 60 * 60 * 1000;

test("sets an issue's repos and its children inherit them", async ({
  page,
  board,
  ashlog,
  github,
}) => {
  const owner = `e2e-repos-${board.key.toLowerCase()}`;
  const [game, site] = [`${owner}/game`, `${owner}/site`];
  for (const repo of [game, site]) github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [game, site],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  for (const repo of [game, site]) await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  const child = board.issues[0] as string;

  await page.goto(`/b/${board.key}/list?issue=${board.epic}`);
  const epic = page.getByRole("complementary", { name: `Issue ${board.epic}` });
  const epicRepos = epic.getByRole("group", { name: "Repos" });
  await expect(epicRepos).toContainText(game);
  await expect(epicRepos).toContainText("(board default)");

  await epicRepos.getByLabel("Add repo").selectOption(site);
  await expect(epicRepos.getByRole("button", { name: `Remove repo ${site}` })).toBeVisible();
  await epicRepos.getByRole("button", { name: `Remove repo ${game}` }).click();
  await expect(epicRepos.getByRole("button", { name: `Remove repo ${game}` })).toBeHidden();
  await expect(epicRepos).not.toContainText("board default");

  await page.goto(`/b/${board.key}/list?issue=${child}`);
  const childRepos = page
    .getByRole("complementary", { name: `Issue ${child}` })
    .getByRole("group", { name: "Repos" });
  await expect(childRepos).toContainText(site);
  await expect(childRepos).toContainText("(inherited from parent)");
  await expect(childRepos.getByRole("button", { name: /Remove repo/ })).toHaveCount(0);

  await ashlog.api("DELETE", `/boards/${board.key}/repos/${site}`);
  await page.reload();
  await expect(childRepos).toContainText("unwatched");
  expect(await ashlog.api("GET", `/issues/${child}`)).toMatchObject({
    repos: [{ repo: site, watched: false }],
    reposSource: "inherited",
  });
});
