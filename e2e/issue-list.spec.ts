import { expect, test } from "./fixtures.ts";

// The List view (#140): issues grouped by epic, blocked and claim, search.

test("the list groups issues by epic and search narrows it", async ({ page, board, ashlog }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const sub = await ashlog
    .api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
      type: "task",
      title: "Store the cookie",
      parent: story,
      columnId: board.todo,
    })
    .then((i) => i.key);
  await ashlog.api("POST", `/issues/${task}/blocked-by`, { blocker: loose });
  await ashlog.api("POST", `/issues/${story}/claim`);

  await page.goto(`/b/${board.key}/list`);
  const list = page.getByRole("main");
  const epicGroup = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  const noEpic = page.getByRole("region", { name: "No epic" });
  await expect(epicGroup.getByRole("listitem")).toHaveText([
    new RegExp(`${story}.*Sign in with a token`),
    new RegExp(`${task}.*Remember the session`),
    new RegExp(`${sub}.*${story} /.*Store the cookie`),
  ]);
  await expect(noEpic.getByRole("listitem")).toHaveText([/Footer overlaps on small screens/]);
  // The epic groups come before No epic.
  await expect(list.getByRole("region")).toHaveCount(2);
  await expect(list.getByRole("region").last()).toHaveAccessibleName("No epic");

  const taskRow = epicGroup.getByRole("listitem", { name: `${task} Remember the session` });
  await expect(taskRow).toContainText(`Blocked by ${loose}`);
  const storyRow = epicGroup.getByRole("listitem", { name: `${story} Sign in with a token` });
  await expect(storyRow).toContainText("In progress");
  await expect(storyRow.getByTitle(/Claimed by/)).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Search issues" });
  await search.fill("cookie");
  await expect(list.getByRole("listitem")).toHaveText([/Store the cookie/]);
  await expect(noEpic).toHaveCount(0);

  // Searching for the epic shows its whole group.
  await search.fill(board.epic);
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(noEpic).toHaveCount(0);

  await search.fill(loose.toLowerCase());
  await expect(list.getByRole("listitem")).toHaveText([/Footer overlaps/]);

  await search.fill("nothing like this");
  await expect(page.getByText('No issues match "nothing like this".')).toBeVisible();
});

test("a long list loads more pages", async ({ page, board, ashlog }) => {
  for (let i = 1; i <= 24; i++) {
    await ashlog.api("POST", `/boards/${board.key}/issues`, { type: "task", title: `Extra ${i}` });
  }
  await page.goto(`/b/${board.key}/list`);
  const list = page.getByRole("main");
  // 28 issues: the first page holds 25 rows, the epic among them.
  await expect(list.getByRole("listitem")).toHaveCount(24);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(27);
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
});
