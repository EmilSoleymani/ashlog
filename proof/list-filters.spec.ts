// List filter chips and the quick-create row (#142): chips kept in the address,
// AND across chips, the empty state, clearing, quick create taking a single
// status and epic from the filters, and collapsible epic groups with the count
// of issues the filters hide, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("filter chips and quick create, in light and dark", async ({ page, board }, testInfo) => {
  const [story, , loose] = board.issues as [string, string, string];
  await page.goto(`/b/${board.key}/list`);
  const rows = page.getByRole("main").getByRole("list").getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(
    page.getByText("In Backlog (Todo if the board has none)", { exact: true }),
  ).toBeVisible();
  await shot(page, testInfo, "01-unfiltered-with-quick-create");

  await page.getByRole("button", { name: "Type", exact: true }).click();
  await page.getByRole("checkbox", { name: "Story" }).check();
  await page.getByRole("checkbox", { name: "Bug" }).check();
  await expect(rows).toHaveText([new RegExp(story), new RegExp(loose)]);
  await shot(page, testInfo, "02-type-chip-open");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Epic", exact: true }).click();
  await page.getByRole("checkbox", { name: `${board.epic} Sign-in flow` }).check();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByRole("button", { name: "Type: Story, Bug" })).toBeVisible();
  await expect(rows).toHaveText([new RegExp(story)]);
  await shot(page, testInfo, "03-type-and-epic-after-reload");

  await page.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("checkbox", { name: "Done" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText("No issues match these filters.")).toBeVisible();
  await shot(page, testInfo, "04-no-match");

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(3);

  await page.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("checkbox", { name: "Todo" }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Epic", exact: true }).click();
  await page.getByRole("checkbox", { name: `${board.epic} Sign-in flow` }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText(`In Todo · under ${board.epic}`)).toBeVisible();
  const title = page.getByRole("textbox", { name: "New issue title" });
  await title.fill("Expire idle sessions");
  await shot(page, testInfo, "05-quick-create-inherits-filters");
  await title.press("Enter");
  const panel = page.getByRole("complementary", { name: /^Issue / });
  await expect(panel).toContainText("Expire idle sessions");
  await expect(panel).toContainText("Todo");
  await shot(page, testInfo, "06-created-in-side-panel");

  // Type=Epic: epics start collapsed with their counts; expanded, the filter stays strict.
  await page.getByRole("button", { name: "Clear filters" }).click();
  const group = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  await group.getByRole("button", { name: `Collapse ${board.epic} Sign-in flow` }).click();
  await expect(group).toContainText("3 issues");
  await shot(page, testInfo, "07-epic-collapsed");
  await page.goto(`/b/${board.key}/list?type=epic`);
  await expect(group.getByRole("button", { name: /^Expand/ })).toBeVisible();
  await shot(page, testInfo, "08-type-epic-collapsed");
  await group.getByRole("button", { name: /^Expand/ }).click();
  await expect(group.getByText("3 issues in this epic, none match.")).toBeVisible();
  await shot(page, testInfo, "09-type-epic-expanded-strict");
  await page.goto(`/b/${board.key}/list?type=epic,story`);
  await expect(group.getByText("2 more issues in this epic don't match.")).toBeVisible();
  await shot(page, testInfo, "10-epic-or-story-hidden-count");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: /^Type/ }).first().click();
  await expect(page.getByRole("group", { name: "Type filter" })).toBeVisible();
  await shot(page, testInfo, "11-filters-dark");
});
