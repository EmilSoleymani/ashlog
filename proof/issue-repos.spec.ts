// Issue repos (#200): the board default shown on an epic, the epic's own list
// after an edit, a child inheriting it, and a repo the board stopped watching
// marked unwatched, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;

test("Issue repos in light and dark", async ({ page, board, ashlog, github }, testInfo) => {
  const owner = `proof-repos-${board.key.toLowerCase()}`;
  const [game, site, docs] = ["game", "site", "docs"].map((n) => `${owner}/${n}`) as [
    string,
    string,
    string,
  ];
  for (const repo of [game, site, docs]) github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [game, site, docs],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  for (const repo of [game, site, docs]) {
    await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  }
  const child = board.issues[0] as string;

  await page.goto(`/b/${board.key}/list?issue=${board.epic}`);
  const epicRepos = page
    .getByRole("complementary", { name: `Issue ${board.epic}` })
    .getByRole("group", { name: "Repos" });
  await expect(epicRepos).toContainText("(board default)");
  await shot(page, testInfo, "01-board-default-light");

  await epicRepos.getByLabel("Add repo").selectOption(site);
  await expect(epicRepos.getByRole("button", { name: `Remove repo ${site}` })).toBeVisible();
  await epicRepos.getByLabel("Add repo").selectOption(docs);
  await expect(epicRepos.getByRole("button", { name: `Remove repo ${docs}` })).toBeVisible();
  await shot(page, testInfo, "02-own-repos-light");

  await page.goto(`/b/${board.key}/list?issue=${child}`);
  const childRepos = page
    .getByRole("complementary", { name: `Issue ${child}` })
    .getByRole("group", { name: "Repos" });
  await expect(childRepos).toContainText("(inherited from parent)");
  await shot(page, testInfo, "03-inherited-light");

  await ashlog.api("DELETE", `/boards/${board.key}/repos/${docs}`);
  await page.reload();
  await expect(childRepos).toContainText("unwatched");
  await shot(page, testInfo, "04-unwatched-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(childRepos).toContainText("unwatched");
  await shot(page, testInfo, "05-unwatched-dark");

  await page.goto(`/b/${board.key}/list?issue=${board.epic}`);
  await expect(epicRepos.getByRole("button", { name: `Remove repo ${site}` })).toBeVisible();
  await shot(page, testInfo, "06-own-repos-dark");
});
