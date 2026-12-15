import { expect, test } from "./fixtures.ts";

// The app shell (#138): sidebar, board switcher, rail, breadcrumbs and theme.

test("switching boards changes the address, the views and the epics", async ({
  page,
  board,
  ashlog,
}) => {
  await ashlog.api("POST", "/boards", { key: `${board.key}X`, name: `${board.name} two` });
  await ashlog.api("POST", `/boards/${board.key}X/issues`, { type: "epic", title: "Billing" });

  await page.goto(`/b/${board.key}`);
  await expect(page).toHaveURL(`/b/${board.key}/list`);
  const views = page.getByRole("navigation", { name: "Board views" });
  await expect(views.getByRole("link", { name: "Sign-in flow" })).toBeVisible();
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs).toHaveText(`${board.name}/List`);

  await page.getByRole("button", { name: board.name }).click();
  await page.getByRole("menuitem", { name: `${board.name} two` }).click();
  await expect(page).toHaveURL(`/b/${board.key}X/list`);
  await expect(views.getByRole("link", { name: "Billing" })).toBeVisible();
  await expect(views.getByRole("link", { name: "Sign-in flow" })).toHaveCount(0);

  await views.getByRole("link", { name: "Board", exact: true }).click();
  await expect(page).toHaveURL(`/b/${board.key}X/board`);
  await page.getByRole("link", { name: "Roster" }).click();
  await expect(crumbs).toHaveText("All boards/Roster");
  // A cross-board page keeps the last board's views in the sidebar.
  await expect(views.getByRole("link", { name: "Billing" })).toBeVisible();
});

test("the collapsed rail is remembered across reloads", async ({ page, board }) => {
  await page.goto(`/b/${board.key}/list`);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.reload();
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  await expect(
    sidebar.getByRole("navigation", { name: "Boards" }).getByRole("link", { name: board.name }),
  ).toBeVisible();
  for (const view of ["List", "Board", "Epics", "Questions", "Roster", "Settings"]) {
    await expect(sidebar.getByRole("link", { name: view, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.reload();
  await expect(sidebar).toHaveAttribute("data-collapsed", "false");
});

test("the theme follows the OS until the toggle picks one", async ({ page, board }) => {
  const html = page.locator("html");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/b/${board.key}/list`);
  await expect(html).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).not.toHaveClass(/dark/);

  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(html).toHaveClass(/dark/);
  await page.reload();
  await expect(html).toHaveClass(/dark/);
});

test("with no boards the shell offers to create one", async ({ page }) => {
  await page.route(/\/boards(\?.*)?$/, (route) =>
    route.request().resourceType() === "document"
      ? route.continue()
      : route.fulfill({ json: { boards: [] } }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No boards yet" })).toBeVisible();
  await page.getByRole("link", { name: "Create a board in Settings" }).click();
  await expect(page).toHaveURL("/settings?new=true");
  await expect(page.getByRole("region", { name: "New board" }).getByLabel("Key")).toBeFocused();
});
