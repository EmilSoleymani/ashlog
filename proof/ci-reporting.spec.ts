// CI reporting (#210): the toggle off with the fine-grained token warning, on
// with an ignore list, a second board refused, and no warning once a classic
// token reaches the repo, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;

test("CI reporting in light and dark", async ({ page, board, ashlog, github }, testInfo) => {
  const owner = `proof-ci-${board.key.toLowerCase()}`;
  const repo = `${owner}/game`;
  github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [repo],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  const other = `${board.key}B`;
  await ashlog.api("POST", "/boards", { key: other, name: "Other board" });
  for (const key of [board.key, other]) await ashlog.api("POST", `/boards/${key}/repos`, { repo });

  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Watched repos" });
  const row = section.getByRole("listitem", { name: repo });
  await section.scrollIntoViewIfNeeded();
  await expect(row.getByRole("note")).toContainText("Only commit statuses are visible");
  await expect(row.getByLabel("Report CI failures")).not.toBeChecked();
  await shot(page, testInfo, "01-off-fine-grained-warning-light");

  await row.getByLabel("Report CI failures").check();
  await row.getByLabel("Ignored checks").fill("codecov/*, lint");
  await row.getByRole("button", { name: "Save ignored checks" }).click();
  await expect(row.getByLabel("Report CI failures")).toBeChecked();
  await expect(row.getByLabel("Ignored checks")).toHaveValue("codecov/*, lint");
  await shot(page, testInfo, "02-on-with-ignore-list-light");

  await page.goto(`/settings?board=${other}`);
  const otherRow = page
    .getByRole("region", { name: "Watched repos" })
    .getByRole("listitem", { name: repo });
  await otherRow.scrollIntoViewIfNeeded();
  await otherRow.getByLabel("Report CI failures").click();
  await expect(otherRow).toContainText(`Board ${board.key} already reports CI failures`);
  await shot(page, testInfo, "03-second-board-refused-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await otherRow.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-second-board-refused-dark");

  github.addToken(`ghp_${owner}`, { login: owner, repos: [repo] });
  await ashlog.api("POST", "/github/connections", { token: `ghp_${owner}` });
  await page.goto(`/settings?board=${board.key}`);
  await row.scrollIntoViewIfNeeded();
  await expect(row.getByLabel("Report CI failures")).toBeChecked();
  await expect(row.getByRole("note")).toHaveCount(0);
  await shot(page, testInfo, "05-on-classic-token-dark");
});
