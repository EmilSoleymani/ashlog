import { expect, test } from "./fixtures.ts";

// The epic page's Tickets tab (#148): epic progress with the canceled note,
// the tree with sub-issues, Hide closed, Expand and Collapse all, Add child
// issue, the tab in the URL and a row opening the shared issue view.

test("the epic page shows progress and the ticket tree", async ({ page, board, ashlog }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const { columns } = await ashlog.api<{ columns: { id: number; name: string }[] }>(
    "GET",
    `/boards/${board.key}`,
  );
  const columnId = (name: string) => columns.find((c) => c.name === name)?.id;
  const sub = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "task",
    title: "Store the cookie",
    parent: story,
  });
  await ashlog.api("PATCH", `/issues/${sub.key}`, { columnId: columnId("Done") });
  await ashlog.api("PATCH", `/issues/${task}`, { columnId: columnId("Done") });
  const canceled = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "spike",
    title: "Try passkeys",
    parent: board.epic,
  });
  await ashlog.api("PATCH", `/issues/${canceled.key}`, { columnId: columnId("Canceled") });
  await ashlog.api("POST", `/issues/${story}/blocked-by`, { blocker: loose });

  await page.goto(`/b/${board.key}/epics`);
  await page.getByRole("link", { name: "Sign-in flow" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/b/${board.key}/epics/${board.epic}$`));

  const progress = page.getByRole("region", { name: "Epic progress" });
  await expect(progress).toContainText("50% done · 1 of 2 issues");
  await expect(progress).toContainText("1 canceled issue is left out.");

  const tickets = page.getByRole("list", { name: "Tickets" });
  const storyRow = tickets.getByRole("listitem", { name: `${story} Sign in with a token` });
  await expect(storyRow).toContainText("Blocked");
  await expect(storyRow).toContainText("1/1");
  await expect(page.getByRole("tab", { name: /Tickets/ })).toContainText("3");
  await expect(tickets.getByText("Store the cookie")).toHaveCount(0);

  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(tickets.getByText("Store the cookie")).toBeVisible();
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(tickets.getByText("Store the cookie")).toHaveCount(0);
  await page.getByRole("button", { name: `Expand ${story}` }).click();
  await expect(tickets.getByText("Store the cookie")).toBeVisible();

  await page.getByRole("checkbox", { name: "Hide closed" }).check();
  await expect(tickets.getByText("Store the cookie")).toHaveCount(0);
  await expect(tickets.getByText("Remember the session")).toHaveCount(0);
  await expect(tickets.getByText("Try passkeys")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Hide closed" }).uncheck();

  await page.getByRole("button", { name: "Add child issue" }).click();
  await page.getByRole("textbox", { name: "New child issue title" }).fill("Sign out everywhere");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(tickets.getByText("Sign out everywhere")).toBeVisible();
  await expect(progress).toContainText("1 of 3 issues");

  await page.getByRole("tab", { name: /Decisions/ }).click();
  await expect(page).toHaveURL(/tab=decisions/);
  await expect(page.getByRole("tabpanel", { name: "Decisions" })).toContainText(
    "No decisions yet.",
  );
  await page.getByRole("tab", { name: /Tickets/ }).click();
  await expect(page).toHaveURL(/tab=tickets/);

  await tickets.getByRole("link", { name: "Sign in with a token" }).click();
  const modal = page.getByRole("dialog", { name: `Issue ${story}` });
  await expect(modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL(/tab=tickets$/);
});
