import { expect, test } from "./fixtures.ts";

// The global New issue dialog (#139): board picker, ticket type and title; the
// new issue starts in Backlog at Needs triage and a toast links to it.

type Created = { key: string; status: string; readiness: string; type: string };

test("creates an issue in Backlog from a cross-board page, on the board picked", async ({
  page,
  board,
  ashlog,
}) => {
  await ashlog.api("POST", "/boards", { key: `${board.key}W`, name: "Website" });
  await page.goto(`/b/${board.key}/list`);
  await page.getByRole("link", { name: "Roster" }).click();
  await expect(page.getByRole("heading", { name: "Roster" })).toBeVisible();

  await page.getByRole("button", { name: "New issue" }).click();
  const dialog = page.getByRole("dialog", { name: "New issue" });
  // The board defaults to the last board visited, even on a cross-board page.
  await expect(dialog.getByLabel("Board")).toHaveValue(board.key);
  await dialog.getByLabel("Board").selectOption(`${board.key}W`);
  await dialog.getByLabel("Ticket type").selectOption("bug");
  await dialog.getByLabel("Title").fill("Footer links are broken");
  await dialog.getByRole("button", { name: "Create issue" }).click();

  await expect(dialog).toBeHidden();
  const toast = page.getByRole("status");
  await expect(toast).toContainText(`Created ${board.key}W-1`);
  const issue = await ashlog.api<Created>("GET", `/issues/${board.key}W-1`);
  expect(issue).toMatchObject({ type: "bug", status: "Backlog", readiness: "needs_triage" });

  await toast.getByRole("link", { name: `${board.key}W-1` }).click();
  await expect(page).toHaveURL(`/b/${board.key}W/list`);
});

test("shows a server error next to the field, and Esc creates nothing", async ({
  page,
  board,
  ashlog,
}) => {
  const count = async () =>
    (await ashlog.api<{ issues: unknown[] }>("GET", `/boards/${board.key}/issues`)).issues.length;
  const before = await count();
  await page.goto(`/b/${board.key}/list`);
  const views = page.getByRole("navigation", { name: "Board views" });

  await page.getByRole("button", { name: "New issue" }).click();
  const dialog = page.getByRole("dialog", { name: "New issue" });
  await expect(dialog.getByLabel("Board")).toHaveValue(board.key);
  await dialog.getByLabel("Title").fill("   ");
  await dialog.getByRole("button", { name: "Create issue" }).click();
  const title = dialog.getByLabel("Title");
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(title).toHaveAccessibleDescription(/Invalid request at title/);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await count()).toBe(before);

  // A new epic shows up in the sidebar at once: the page's data refreshes.
  await page.getByRole("button", { name: "New issue" }).click();
  await dialog.getByLabel("Ticket type").selectOption("epic");
  await dialog.getByLabel("Title").fill("Onboarding");
  await dialog.getByRole("button", { name: "Create issue" }).click();
  await expect(views.getByRole("link", { name: "Onboarding" })).toBeVisible();
});
