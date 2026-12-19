// Watched repos (#199): the empty state, two watched repos with the default
// badge, the default moved, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;

test("Watched repos in light and dark", async ({ page, board, ashlog, github }, testInfo) => {
  const owner = `proof-${board.key.toLowerCase()}`;
  for (const name of ["game", "ashlog", "site"]) github.addRepo(`${owner}/${name}`);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [`${owner}/game`, `${owner}/ashlog`, `${owner}/site`],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });

  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Watched repos" });
  await section.scrollIntoViewIfNeeded();
  await expect(section).toContainText("This board watches no repos yet.");
  await shot(page, testInfo, "01-no-watched-repos-light");

  for (const name of ["game", "ashlog"]) {
    await section.getByLabel("Repo to watch").selectOption(`${owner}/${name}`);
    await section.getByRole("button", { name: "Watch repo" }).click();
    await expect(section.getByRole("listitem", { name: `${owner}/${name}` })).toBeVisible();
  }
  await expect(section.getByRole("listitem", { name: `${owner}/game` })).toContainText("Default");
  await shot(page, testInfo, "02-watched-repos-light");

  const ashlogRepo = section.getByRole("listitem", { name: `${owner}/ashlog` });
  await ashlogRepo.getByRole("button", { name: "Make default" }).click();
  await expect(ashlogRepo).toContainText("Default");
  await shot(page, testInfo, "03-default-moved-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await section.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-watched-repos-dark");
});
