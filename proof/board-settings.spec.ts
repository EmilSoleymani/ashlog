// Board settings (#154): new board, board name and archive, columns and labels,
// with server refusals shown next to their controls.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("board settings in light and dark", async ({ page, board, ashlog }, testInfo) => {
  for (const [name, color] of [
    ["bug", "red"],
    ["design", "violet"],
    ["docs", "sky"],
  ])
    await ashlog.api("POST", `/boards/${board.key}/labels`, { name, color });
  await page.goto(`/b/${board.key}/list`);
  await page.getByRole("button", { name: board.name }).click();
  await page.getByRole("menuitem", { name: "New board" }).click();
  const form = page.getByRole("region", { name: "New board" });
  await expect(form.getByLabel("Key")).toBeFocused();
  await shot(page, testInfo, "01-settings-light");

  await form.getByLabel("Key").fill("9web");
  await expect(form.getByLabel("Key")).toHaveAttribute("aria-invalid", "true");
  await shot(page, testInfo, "02-key-checked-as-typed-light");

  const columns = page.getByRole("list", { name: "Columns" });
  await columns.getByRole("button", { name: "Remove Done" }).click();
  await expect(columns.getByRole("listitem", { name: "Done" }).getByRole("alert")).toBeVisible();
  await columns.getByRole("button", { name: "Remove Todo" }).click();
  await expect(columns.getByRole("listitem", { name: "Todo" }).getByRole("alert")).toBeVisible();
  await columns.getByRole("button", { name: "Move In review left" }).click();
  await expect(columns.getByRole("listitem").nth(2)).toHaveAccessibleName("In review");
  await columns.getByRole("listitem", { name: "Done" }).scrollIntoViewIfNeeded();
  await shot(page, testInfo, "03-column-refusals-and-reorder-light");

  await useDarkTheme(page);
  const labels = page.getByRole("list", { name: "Labels" });
  const docs = labels.getByRole("listitem", { name: "docs" });
  await docs.getByLabel("Name of docs").fill("Bug");
  await docs.getByRole("button", { name: "Rename" }).click();
  await expect(docs.getByRole("alert")).toBeVisible();
  await labels
    .getByRole("listitem", { name: "design" })
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(labels.getByRole("button", { name: "Restore" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await docs.getByRole("alert").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-labels-dark");

  await form.getByLabel("Key").fill(`${board.key}S`);
  await form.getByLabel("Name").fill("Website");
  await shot(page, testInfo, "05-new-board-dark");
  await form.getByRole("button", { name: "Create board" }).click();
  await expect(page).toHaveURL(`/b/${board.key}S/list`);
  await page.getByRole("button", { name: "Website" }).click();
  await expect(page.getByRole("menuitem", { name: `${board.key}S Website` })).toBeVisible();
  await shot(page, testInfo, "06-new-board-in-switcher-dark");
});
