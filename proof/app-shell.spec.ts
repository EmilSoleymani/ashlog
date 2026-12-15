// The app shell (#138). Copy this pattern for every UI ticket: walk the
// feature's main flow, take a named shot at each state a reviewer should see,
// and check each state with an expect so a broken page fails the proof run.
// CI runs a proof spec only when the PR adds or edits it (scripts/ui-proof.ts).
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("app shell in light and dark", async ({ page, board, ashlog }, testInfo) => {
  await ashlog.api("POST", "/boards", { key: `${board.key}W`, name: "Website" });

  await page.goto("/");
  await expect(page).toHaveURL(`/b/${board.key}/list`);
  // The list links the epic too; the sidebar's link is the one under Board views.
  const epicLink = page
    .getByRole("navigation", { name: "Board views" })
    .getByRole("link", { name: "Sign-in flow" });
  await expect(epicLink).toBeVisible();
  await shot(page, testInfo, "01-sidebar-light");

  await page.getByRole("button", { name: board.name }).click();
  await expect(page.getByRole("menu", { name: "Boards" })).toBeVisible();
  await shot(page, testInfo, "02-board-switcher");
  await page.keyboard.press("Escape");

  await epicLink.click();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText(board.epic);
  await shot(page, testInfo, "03-epic-page");

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await shot(page, testInfo, "04-rail-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "05-rail-dark");

  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.getByRole("link", { name: "Questions" }).click();
  await expect(page.getByRole("heading", { name: "Questions" })).toBeVisible();
  await shot(page, testInfo, "06-sidebar-dark");

  await page.route(/\/boards(\?.*)?$/, (route) =>
    route.request().resourceType() === "document"
      ? route.continue()
      : route.fulfill({ json: { boards: [] } }),
  );
  await page.evaluate("localStorage.removeItem('ashlog-board')");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No boards yet" })).toBeVisible();
  await shot(page, testInfo, "07-no-boards-dark");
});
