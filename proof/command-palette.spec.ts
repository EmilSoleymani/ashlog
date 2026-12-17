// The command palette (#158): opened empty, filtered by words, and a typed
// issue key with its issue first, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("command palette in light and dark", async ({ page, board }, testInfo) => {
  const key = board.issues[0] as string;
  await page.goto(`/b/${board.key}/list`);
  await expect(
    page
      .getByRole("navigation", { name: "Board views" })
      .getByRole("link", { name: "Sign-in flow" }),
  ).toBeVisible();

  const palette = page.getByRole("dialog", { name: "Command palette" });
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette.getByRole("option", { selected: true })).toHaveText("New issue");
  await page.keyboard.press("ArrowDown");
  await expect(palette.getByRole("option", { selected: true })).toHaveText("Switch to dark theme");
  await shot(page, testInfo, "01-open-arrow-light");

  await page.getByRole("combobox", { name: /^Search commands/ }).pressSequentially("sign");
  await expect(palette.getByRole("group", { name: "Issues" })).toContainText(key);
  await shot(page, testInfo, "02-words-light");

  await page.getByRole("combobox", { name: /^Search commands/ }).fill(key);
  await expect(palette.getByRole("option").first()).toContainText(key);
  await shot(page, testInfo, "03-key-first-light");

  await page.getByRole("combobox", { name: /^Search commands/ }).fill("zzzz nothing");
  await expect(palette).toContainText("No results.");
  await shot(page, testInfo, "04-no-results-light");
  await page.keyboard.press("Escape");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("combobox", { name: /^Search commands/ }).fill(key);
  await expect(palette.getByRole("option").first()).toContainText(key);
  await shot(page, testInfo, "05-key-first-dark");

  await page.keyboard.press("Enter");
  await expect(page.getByRole("complementary", { name: `Issue ${key}` })).toBeVisible();
  await shot(page, testInfo, "06-issue-opened-dark");
});
