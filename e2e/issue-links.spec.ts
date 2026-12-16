import { expect, test } from "./fixtures.ts";

// Parent and blocker pickers, sub-issues and comments in the issue view (#144).

test("blockers, parent, sub-issues and comments from the issue view", async ({ page, board }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  await page.goto(`/b/${board.key}/list?issue=${story}`);
  const panel = page.getByRole("complementary", { name: `Issue ${story}` });
  const links = panel.getByRole("region", { name: "Links" });

  // Add a blocker: the list's Blocked tag follows without a reload.
  await links.getByRole("button", { name: "Add blocker" }).click();
  await links.getByRole("textbox", { name: "Blocked by" }).fill(loose);
  await links
    .getByRole("list", { name: /matches/ })
    .getByRole("button", { name: new RegExp(loose) })
    .click();
  await expect(links.getByRole("link", { name: loose })).toBeVisible();
  await expect(page.getByText(`Blocked by ${loose}`)).toBeVisible();

  // The reverse link would be a cycle: the refusal names the path next to the picker.
  await page.goto(`/b/${board.key}/list?issue=${loose}`);
  const loosePanel = page.getByRole("complementary", { name: `Issue ${loose}` });
  const looseLinks = loosePanel.getByRole("region", { name: "Links" });
  await expect(looseLinks.getByRole("link", { name: story })).toBeVisible();
  await looseLinks.getByRole("button", { name: "Add blocker" }).click();
  await looseLinks.getByRole("textbox", { name: "Blocked by" }).fill(story);
  await looseLinks
    .getByRole("list", { name: /matches/ })
    .getByRole("button", { name: new RegExp(story) })
    .click();
  await expect(looseLinks.getByRole("alert")).toContainText(`${loose} > ${story} > ${loose}`);

  // Remove it from the blocking side: the tag goes away.
  await looseLinks.getByRole("button", { name: `Stop blocking ${story}` }).click();
  await expect(page.getByText(`Blocked by ${loose}`)).toHaveCount(0);

  // Add a sub-issue in place: it shows under Sub-issues and in the list.
  await page.goto(`/b/${board.key}/list?issue=${story}`);
  const subs = panel.getByRole("region", { name: "Sub-issues" });
  await subs.getByRole("button", { name: "Add sub-issue" }).click();
  await subs.getByRole("textbox", { name: "New sub-issue title" }).fill("Show the token field");
  await subs.getByRole("button", { name: "Add", exact: true }).click();
  await expect(subs.getByText("Show the token field")).toBeVisible();
  await expect(page.getByRole("link", { name: "Show the token field" })).toBeVisible();
  // Like the New issue dialog, a new sub-issue starts in Backlog.
  await expect(
    subs.getByRole("listitem").filter({ hasText: "Show the token field" }),
  ).toContainText("Backlog");

  // A hierarchy refusal: the story has a child now, so it cannot sit under the task.
  const details = panel.getByRole("complementary", { name: "Details" });
  await details.getByRole("button", { name: "Change" }).click();
  await details.getByRole("textbox", { name: "Parent" }).fill(task);
  await details
    .getByRole("list", { name: /matches/ })
    .getByRole("button", { name: new RegExp(task) })
    .click();
  await expect(details.getByRole("alert")).toContainText(`${story} has children`);

  // Clear and set the loose issue's parent.
  await page.goto(`/b/${board.key}/list?issue=${loose}`);
  const looseDetails = loosePanel.getByRole("complementary", { name: "Details" });
  await looseDetails.getByRole("button", { name: "Set parent" }).click();
  await looseDetails.getByRole("textbox", { name: "Parent" }).fill(board.epic);
  await looseDetails
    .getByRole("list", { name: /matches/ })
    .getByRole("button", { name: new RegExp(board.epic) })
    .click();
  const crumbs = loosePanel.getByRole("navigation", { name: "Issue breadcrumb" });
  await expect(crumbs).toContainText(`${board.key}/${board.epic}/${loose}`);
  await looseDetails.getByRole("button", { name: "Clear" }).click();
  await expect(crumbs).toContainText(`${board.key}/${loose}`);

  // Comments post, render as Markdown and show their author (the person is the owner, "default").
  await loosePanel.getByRole("textbox", { name: "Add a comment" }).fill("Fixed in **#12**.");
  await loosePanel.getByRole("button", { name: "Comment" }).click();
  const comments = loosePanel.getByRole("tabpanel", { name: "Comments" });
  await expect(comments.locator("strong")).toHaveText("#12");
  await expect(comments.getByRole("listitem").first()).toContainText("default");
  await expect(loosePanel.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
});
