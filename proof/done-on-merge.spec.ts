// Done on merge (#203): the board setting, then a merge on GitHub moving an In
// review card to Done while the board is open, and the move in its history as
// GitHub, in light and dark.
import { POLLED, reviewBoard } from "../e2e/done-on-merge.ts";
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("Done on merge in light and dark", async ({ page, board, ashlog, github }, testInfo) => {
  test.slow();
  const { repos, first, second, mergeOn } = await reviewBoard(ashlog, github, board);

  await page.goto(`/settings?board=${board.key}`);
  const toggle = page.getByLabel("Move issues to Done on merge");
  await expect(toggle).toBeChecked();
  await shot(page, testInfo, "01-setting-on-by-default-light");
  await toggle.uncheck();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "02-setting-off-dark");
  await toggle.check();
  await expect(toggle).toBeEnabled();
  await page.emulateMedia({ colorScheme: "light" });

  await page.goto(`/b/${board.key}/board`);
  const cell = (name: string) => page.getByRole("list", { name: new RegExp(name) });
  await expect(cell("In review").getByRole("listitem")).toHaveCount(2);
  await shot(page, testInfo, "03-two-in-review-light");
  await mergeOn(repos[0], first);
  await expect(cell("Done").getByRole("listitem", { name: new RegExp(first) })).toBeVisible(POLLED);
  await expect(cell("In review").getByRole("listitem")).toHaveCount(1);
  await shot(page, testInfo, "04-merged-moved-to-done-light");

  await page.goto(`/b/${board.key}/list?issue=${first}`);
  const panel = page.getByRole("complementary", { name: `Issue ${first}` });
  await panel.getByRole("tab", { name: "History" }).click();
  const moved = panel.getByRole("listitem").filter({ hasText: "moved it" });
  await expect(moved.filter({ hasText: "GitHub" })).toBeVisible();
  await moved.last().scrollIntoViewIfNeeded();
  await shot(page, testInfo, "05-history-by-github-light");
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "06-history-by-github-dark");

  await page.goto(`/b/${board.key}/board`);
  await expect(cell("In review").getByRole("listitem", { name: new RegExp(second) })).toBeVisible();
  await shot(page, testInfo, "07-board-dark");
});
