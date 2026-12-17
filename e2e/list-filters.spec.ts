import { expect, test } from "./fixtures.ts";

// List filter chips and the quick-create row (#142).

test("filter chips narrow the list, survive a reload and clear", async ({ page, board }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  await page.goto(`/b/${board.key}/list`);
  const list = page.getByRole("main");
  const rows = list.getByRole("list").getByRole("listitem");
  await expect(rows).toHaveCount(3);

  await page.getByRole("button", { name: "Type", exact: true }).click();
  await page.getByRole("checkbox", { name: "Story" }).check();
  await page.getByRole("checkbox", { name: "Bug" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Type filter" })).toHaveCount(0);
  await expect(rows).toHaveText([new RegExp(story), new RegExp(loose)]);
  await expect(page).toHaveURL(/type=story%2Cbug|type=story,bug/);

  // AND across chips: Story or Bug, and under the epic.
  await page.getByRole("button", { name: "Epic", exact: true }).click();
  await page.getByRole("checkbox", { name: `${board.epic} Sign-in flow` }).check();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveText([new RegExp(story)]);

  await page.reload();
  await expect(page.getByRole("button", { name: "Type: Story, Bug" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Epic: ${board.epic} Sign-in flow` }),
  ).toBeVisible();
  await expect(rows).toHaveText([new RegExp(story)]);

  await page.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("checkbox", { name: "Done" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText("No issues match these filters.")).toBeVisible();

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveText([new RegExp(story), new RegExp(task), new RegExp(loose)]);
  await expect(page).not.toHaveURL(/type=|status=|epic=/);
});

test("quick create takes a single status and epic from the filters", async ({
  page,
  board,
  ashlog,
}) => {
  await page.goto(`/b/${board.key}/list`);
  const title = page.getByRole("textbox", { name: "New issue title" });

  // No filters: no column sent, so the core puts it in Backlog, and no epic.
  await expect(
    page.getByText("In Backlog (Todo if the board has none)", { exact: true }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "Ticket type" }).selectOption("bug");
  await title.fill("Loose quick bug");
  await title.press("Enter");
  const panel = page.getByRole("complementary", { name: /^Issue / });
  await expect(panel).toContainText("Loose quick bug");
  const looseKey = new URL(page.url()).searchParams.get("issue") ?? "";
  const loose = await ashlog.api<{ type: string; status: string; parentKey: string | null }>(
    "GET",
    `/issues/${looseKey}`,
  );
  expect(loose).toMatchObject({ type: "bug", status: "Backlog", parentKey: null });

  await page.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("checkbox", { name: "Todo" }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Epic", exact: true }).click();
  await page.getByRole("checkbox", { name: `${board.epic} Sign-in flow` }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText(`In Todo · under ${board.epic}`)).toBeVisible();

  await title.fill("Quick task under the epic");
  await title.press("Enter");
  await expect(title).toHaveValue("");
  await expect(panel).toContainText("Quick task under the epic");
  const key = new URL(page.url()).searchParams.get("issue") ?? "";
  await expect(page).toHaveURL(/status=/);
  const created = await ashlog.api<{ type: string; status: string; parentKey: string | null }>(
    "GET",
    `/issues/${key}`,
  );
  expect(created).toMatchObject({ type: "task", status: "Todo", parentKey: board.epic });
  const group = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  await expect(
    group.getByRole("listitem", { name: `${key} Quick task under the epic` }),
  ).toBeVisible();
});

test("epic groups collapse, and Type=Epic shows them collapsed with their counts", async ({
  page,
  board,
}) => {
  const [story, task] = board.issues as [string, string, string];
  await page.goto(`/b/${board.key}/list`);
  const group = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  const toggle = group.getByRole("button", { name: `Collapse ${board.epic} Sign-in flow` });
  await expect(group.getByRole("listitem")).toHaveCount(2);
  await toggle.click();
  await expect(group.getByRole("listitem")).toHaveCount(0);
  await expect(group).toContainText("2 issues");
  await group.getByRole("button", { name: `Expand ${board.epic} Sign-in flow` }).click();
  await expect(group.getByRole("listitem")).toHaveText([new RegExp(story), new RegExp(task)]);

  // Only epics: the epic starts collapsed and counts what the filter hides.
  await page.goto(`/b/${board.key}/list?type=epic`);
  await expect(
    group.getByRole("button", { name: `Expand ${board.epic} Sign-in flow` }),
  ).toBeVisible();
  await expect(group).toContainText("2 issues");
  await expect(group).not.toContainText("No issues in this epic yet");
  // Filters stay strict when it is expanded.
  await group.getByRole("button", { name: `Expand ${board.epic} Sign-in flow` }).click();
  await expect(group.getByText("2 issues in this epic, none match.")).toBeVisible();

  // Epic or Story: the epic opens with its story and counts the rest.
  await page.goto(`/b/${board.key}/list?type=epic,story`);
  await expect(group.getByRole("listitem")).toHaveText([new RegExp(story)]);
  await expect(group.getByText("1 more issue in this epic doesn't match.")).toBeVisible();
});
