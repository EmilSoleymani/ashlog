// The global New issue dialog (#139), from a board page and a cross-board page.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("new issue dialog in light and dark", async ({ page, board, ashlog }, testInfo) => {
  await ashlog.api("POST", "/boards", { key: `${board.key}W`, name: "Website" });
  await page.goto(`/b/${board.key}/list`);
  const dialog = page.getByRole("dialog", { name: "New issue" });

  await page.getByRole("button", { name: "New issue" }).click();
  await expect(dialog.getByLabel("Board")).toHaveValue(board.key);
  await shot(page, testInfo, "01-dialog-light");

  await dialog.getByLabel("Title").fill("   ");
  await dialog.getByRole("button", { name: "Create issue" }).click();
  await expect(dialog.getByLabel("Title")).toHaveAttribute("aria-invalid", "true");
  await shot(page, testInfo, "02-title-error-light");

  await dialog.getByLabel("Ticket type").selectOption("story");
  await dialog.getByLabel("Title").fill("Invite teammates by link");
  await dialog.getByRole("button", { name: "Create issue" }).click();
  await expect(page.getByRole("status")).toContainText("Created");
  await shot(page, testInfo, "03-created-toast-light");

  await useDarkTheme(page);
  await page.getByRole("link", { name: "Questions" }).click();
  await expect(page.getByRole("heading", { name: "Questions" })).toBeVisible();
  await page.getByRole("button", { name: "New issue" }).click();
  await dialog.getByLabel("Board").selectOption(`${board.key}W`);
  await dialog.getByLabel("Ticket type").selectOption("bug");
  await dialog.getByLabel("Title").fill("Footer links are broken");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "04-cross-board-dark");

  await dialog.getByRole("button", { name: "Create issue" }).click();
  await expect(page.getByRole("status")).toContainText(`Created ${board.key}W-1`);
  await shot(page, testInfo, "05-created-toast-dark");

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("button", { name: "New issue" }).click();
  await expect(dialog).toBeVisible();
  await shot(page, testInfo, "06-from-rail-dark");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
