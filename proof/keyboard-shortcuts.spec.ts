// Keyboard shortcuts and the shortcut help (#157).
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("keyboard shortcuts in light and dark", async ({ page, board }, testInfo) => {
  await page.goto(`/b/${board.key}/list`);
  await expect(page.getByRole("link", { name: "Sign-in flow" }).first()).toBeVisible();

  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Go to Questions")).toBeVisible();
  await shot(page, testInfo, "01-help-light");
  await page.keyboard.press("Escape");

  await page.keyboard.press("g");
  await page.keyboard.press("b");
  await expect(page).toHaveURL(`/b/${board.key}/board`);
  await shot(page, testInfo, "02-g-then-b-board");

  await page.keyboard.press("s");
  await expect(page.getByRole("menu", { name: "Boards" })).toBeVisible();
  await shot(page, testInfo, "03-s-board-switcher-with-hints");
  await page.keyboard.press("Escape");

  await useDarkTheme(page);
  await page.keyboard.press("[");
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.keyboard.press("?");
  await expect(help).toBeVisible();
  await shot(page, testInfo, "04-help-dark-rail");
  await page.keyboard.press("Escape");

  await page.keyboard.press("c");
  await expect(page.getByRole("dialog", { name: "New issue" })).toBeVisible();
  await shot(page, testInfo, "05-c-new-issue-dark");
});
