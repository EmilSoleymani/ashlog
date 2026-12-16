// Parent and blocker pickers, sub-issues and comments in the issue view
// (#144): the picker, a cycle refused with its path next to the picker, the
// Blocked tag following in the list, a sub-issue added in place, a hierarchy
// refusal next to the parent field, and a posted comment, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("links, parent, sub-issues and comments, in light and dark", async ({
  page,
  board,
  ashlog,
}, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  await ashlog.api("POST", `/issues/${loose}/blocked-by`, { blocker: story });

  await page.goto(`/b/${board.key}/list?issue=${story}`);
  const panel = page.getByRole("complementary", { name: `Issue ${story}` });
  const links = panel.getByRole("region", { name: "Links" });
  await expect(links.getByRole("link", { name: loose })).toBeVisible();
  await shot(page, testInfo, "01-links-light");

  await links.getByRole("button", { name: "Add blocker" }).click();
  await links.getByRole("textbox", { name: "Blocked by" }).fill(loose);
  const matches = links.getByRole("list", { name: "Blocked by matches" });
  await expect(matches.getByRole("button", { name: new RegExp(loose) })).toBeVisible();
  await shot(page, testInfo, "02-blocker-picker");

  await matches.getByRole("button", { name: new RegExp(loose) }).click();
  await expect(links.getByRole("alert")).toContainText(`${story} > ${loose} > ${story}`);
  await links.getByRole("alert").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "03-cycle-refused");

  await links.getByRole("button", { name: "Cancel" }).click();
  await links.getByRole("button", { name: "Add blocker" }).click();
  await links.getByRole("textbox", { name: "Blocked by" }).fill(task);
  await matches.getByRole("button", { name: new RegExp(task) }).click();
  await expect(page.getByText(`Blocked by ${task}`)).toBeVisible();
  await shot(page, testInfo, "04-blocked-tag-in-list");

  const subs = panel.getByRole("region", { name: "Sub-issues" });
  await subs.getByRole("button", { name: "Add sub-issue" }).click();
  await subs.getByRole("textbox", { name: "New sub-issue title" }).fill("Show the token field");
  await subs.getByRole("button", { name: "Add", exact: true }).click();
  await expect(subs.getByText("Show the token field")).toBeVisible();
  await subs.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "05-sub-issue-added");

  const details = panel.getByRole("complementary", { name: "Details" });
  await details.getByRole("button", { name: "Change" }).click();
  await details.getByRole("textbox", { name: "Parent" }).fill(loose);
  await details
    .getByRole("list", { name: "Parent matches" })
    .getByRole("button", { name: new RegExp(loose) })
    .click();
  await expect(details.getByRole("alert")).toContainText("has children");
  await details.getByRole("alert").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "06-parent-refused");

  await useDarkTheme(page);
  await page.goto(`/b/${board.key}/list?issue=${loose}&modal=true`);
  await expect(page.locator("html")).toHaveClass(/dark/);
  const modal = page.getByRole("dialog", { name: `Issue ${loose}` });
  await modal.getByRole("button", { name: "Set parent" }).click();
  await modal.getByRole("textbox", { name: "Parent" }).fill(board.epic);
  await expect(
    modal.getByRole("list", { name: "Parent matches" }).getByRole("button").first(),
  ).toBeVisible();
  await shot(page, testInfo, "07-parent-picker-dark");

  await modal
    .getByRole("list", { name: "Parent matches" })
    .getByRole("button", { name: new RegExp(board.epic) })
    .click();
  await expect(modal.getByRole("navigation", { name: "Issue breadcrumb" })).toContainText(
    board.epic,
  );
  await modal
    .getByRole("textbox", { name: "Add a comment" })
    .fill("Repro on a **320px** screen:\n\n- open the list\n- scroll down");
  await modal.getByRole("button", { name: "Comment" }).click();
  await expect(modal.getByRole("tabpanel", { name: "Comments" }).locator("strong")).toHaveText(
    "320px",
  );
  await shot(page, testInfo, "08-parent-set-and-comment-dark");
});
