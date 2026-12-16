// The epic page with its Tickets tab (#148): the Epics view, the epic laid out
// like an issue with epic progress, the ticket tree expanded and filtered, and
// a new child issue, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("epic page in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const { columns } = await ashlog.api<{ columns: { id: number; name: string }[] }>(
    "GET",
    `/boards/${board.key}`,
  );
  const columnId = (name: string) => columns.find((c) => c.name === name)?.id;
  const create = (body: object) =>
    ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, body).then((i) => i.key);
  await ashlog.api("PATCH", `/issues/${board.epic}`, {
    description: "Let a person sign in with an API token and **stay signed in**.",
  });
  const sub = await create({ type: "task", title: "Store the cookie", parent: story });
  await create({ type: "task", title: "Expire old sessions", parent: story });
  await ashlog.api("PATCH", `/issues/${sub}`, { columnId: columnId("Done") });
  await ashlog.api("PATCH", `/issues/${story}`, { columnId: columnId("In progress") });
  await ashlog.api("PATCH", `/issues/${task}`, { columnId: columnId("Done") });
  const review = await create({ type: "bug", title: "Token field trims", parent: board.epic });
  await ashlog.api("PATCH", `/issues/${review}`, { columnId: columnId("In review") });
  const spike = await create({ type: "spike", title: "Try passkeys", parent: board.epic });
  await ashlog.api("PATCH", `/issues/${spike}`, { columnId: columnId("Canceled") });
  await ashlog.api("POST", `/issues/${review}/blocked-by`, { blocker: loose });

  await page.goto(`/b/${board.key}/epics`);
  await expect(page.getByRole("list", { name: "Epics" })).toContainText("1 of 3 done");
  await shot(page, testInfo, "01-epics-view");

  await page.getByRole("list", { name: "Epics" }).getByRole("link").click();
  const progress = page.getByRole("region", { name: "Epic progress" });
  await expect(progress).toContainText("33% done · 1 of 3 issues");
  await expect(progress).toContainText("1 canceled issue is left out.");
  await shot(page, testInfo, "02-epic-page-light");

  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(page.getByText("Store the cookie")).toBeVisible();
  await shot(page, testInfo, "03-expanded");

  await page.getByRole("checkbox", { name: "Hide closed" }).check();
  await expect(page.getByText("Store the cookie")).toHaveCount(0);
  await shot(page, testInfo, "04-hide-closed");
  await page.getByRole("checkbox", { name: "Hide closed" }).uncheck();

  await page.getByRole("button", { name: "Add child issue" }).click();
  await page.getByRole("textbox", { name: "New child issue title" }).fill("Sign out everywhere");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Sign out everywhere")).toBeVisible();
  await shot(page, testInfo, "05-child-added");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(progress).toContainText("1 of 4 issues");
  await shot(page, testInfo, "06-epic-page-dark");

  await page.getByRole("tab", { name: /Risks/ }).click();
  await expect(page.getByRole("tabpanel", { name: "Risks" })).toBeVisible();
  await shot(page, testInfo, "07-placeholder-tab-dark");

  await page.getByRole("tab", { name: /Tickets/ }).click();
  await page.getByRole("link", { name: "Token field trims" }).click();
  await expect(page.getByRole("dialog", { name: `Issue ${review}` })).toBeVisible();
  await shot(page, testInfo, "08-issue-modal-dark");
});
