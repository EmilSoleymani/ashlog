import { expect, test } from "./fixtures.ts";

// Watched repos (#199): watch two repos a connection reaches, move the default
// and unwatch the default, against the worker's fake GitHub.

const DAY = 24 * 60 * 60 * 1000;

test("watches repos and moves the default", async ({ page, board, ashlog, github }) => {
  const owner = `e2e-watch-${board.key.toLowerCase()}`;
  github.addRepo(`${owner}/game`);
  github.addRepo(`${owner}/site`);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [`${owner}/game`, `${owner}/site`],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });

  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Watched repos" });
  await expect(section).toContainText("This board watches no repos yet.");
  await section.getByLabel("Repo to watch").selectOption(`${owner}/game`);
  await section.getByRole("button", { name: "Watch repo" }).click();
  const game = section.getByRole("listitem", { name: `${owner}/game` });
  await expect(game).toContainText("Default");

  await section.getByLabel("Repo to watch").selectOption(`${owner}/site`);
  await section.getByRole("button", { name: "Watch repo" }).click();
  const site = section.getByRole("listitem", { name: `${owner}/site` });
  await site.getByRole("button", { name: "Make default" }).click();
  await expect(site).toContainText("Default");
  await expect(game.getByRole("button", { name: "Make default" })).toBeVisible();

  await site.getByRole("button", { name: "Unwatch" }).click();
  await expect(site).toBeHidden();
  await expect(game).toContainText("Default");
  const res = await ashlog.api("GET", `/boards/${board.key}/repos`);
  expect(res).toEqual({
    repos: [expect.objectContaining({ repo: `${owner}/game`, isDefault: true })],
  });
});
