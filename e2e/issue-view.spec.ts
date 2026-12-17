import { expect, test } from "./fixtures.ts";

// The issue view (#141): one read-only view in the side panel and the modal.

const DESCRIPTION = [
  "## Plan",
  "",
  "Use **bold** steps:",
  "",
  "- first",
  "- second",
  "",
  '<img src="x" onerror="window.__xss = 1"> <script>window.__xss = 2</script>',
  "",
  "[bad link](javascript:window.__xss=3)",
].join("\n");

test("the issue view opens in the panel and the modal", async ({ page, board, ashlog }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const sub = await ashlog
    .api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
      type: "task",
      title: "Store the cookie",
      parent: story,
      columnId: board.todo,
    })
    .then((i) => i.key);
  await ashlog.api("PATCH", `/issues/${story}`, { description: DESCRIPTION });
  await ashlog.api("POST", `/issues/${story}/blocked-by`, { blocker: loose });
  await ashlog.api("POST", `/issues/${story}/comments`, { body: "Looks *good* to me" });

  await page.goto(`/b/${board.key}/list`);
  await page.getByRole("link", { name: "Sign in with a token" }).click();
  await expect(page).toHaveURL(new RegExp(`issue=${story}`));

  const panel = page.getByRole("complementary", { name: `Issue ${story}` });
  await expect(panel.getByRole("heading", { name: "Sign in with a token" })).toBeVisible();
  const crumbs = panel.getByRole("navigation", { name: "Issue breadcrumb" });
  await expect(crumbs).toContainText(`${board.key}/${board.epic}/${story}`);
  const fields = panel.getByRole("definition");
  await expect(fields).toContainText(["Story", "Todo", "Needs triage"]);

  // Markdown renders, and raw HTML and javascript: links do not.
  const description = panel.getByRole("region", { name: "Description" });
  await expect(description.getByRole("heading", { name: "Plan" })).toBeVisible();
  await expect(description.locator("strong")).toHaveText("bold");
  await expect(description.getByRole("listitem")).toHaveText(["first", "second"]);
  await expect(description.locator("img, script")).toHaveCount(0);
  await expect(description.getByText("bad link")).not.toHaveAttribute("href", /javascript/);
  expect(await page.evaluate("window.__xss")).toBeUndefined();

  await expect(panel.getByRole("region", { name: "Sub-issues" })).toContainText(sub);
  await expect(panel.getByRole("region", { name: "Links" })).toContainText(loose);
  await expect(panel.getByRole("tabpanel", { name: "Comments" })).toContainText("Looks good to me");
  await panel.getByRole("tab", { name: "History" }).click();
  await expect(panel.getByRole("tabpanel", { name: "History" })).toContainText("commented");

  // Expand into the modal, step with j / k, close with Esc.
  await panel.getByRole("link", { name: "Open in modal" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toHaveAccessibleName(`Issue ${story}`);
  await expect(modal.getByRole("heading", { name: "Sign in with a token" })).toBeVisible();
  await page.keyboard.press("j");
  await expect(modal).toHaveAccessibleName(`Issue ${task}`);
  await expect(page).toHaveURL(new RegExp(`issue=${task}.*modal=true`));
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await expect(modal).toHaveAccessibleName(`Issue ${board.epic}`);
  await expect(modal.getByRole("definition").filter({ hasText: "Always top level" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(page).toHaveURL(`/b/${board.key}/list`);

  // A deep link opens the issue straight away, after a reload too.
  await page.goto(`/b/${board.key}/list?issue=${sub}&modal=true`);
  await expect(page.getByRole("dialog", { name: `Issue ${sub}` })).toBeVisible();
  await page.reload();
  const deep = page.getByRole("dialog", { name: `Issue ${sub}` });
  await expect(deep.getByRole("navigation", { name: "Issue breadcrumb" })).toContainText(
    `${board.epic}/${story}/${sub}`,
  );
  await page.keyboard.press("Escape");
  await expect(deep).toHaveCount(0);
});

test("an archived issue opened by key shows as archived", async ({ page, board, ashlog }) => {
  const loose = board.issues[2] as string;
  await ashlog.api("POST", `/issues/${loose}/archive`);
  await page.goto(`/b/${board.key}/list?issue=${loose.toLowerCase()}`);
  const panel = page.getByRole("complementary", { name: `Issue ${loose}` });
  await expect(panel.getByRole("status")).toContainText("Archived");
  await expect(
    panel.getByRole("heading", { name: "Footer overlaps on small screens" }),
  ).toBeVisible();
  // It is not on the list, and Esc still closes the panel.
  await expect(page.getByRole("region", { name: "No epic" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});
