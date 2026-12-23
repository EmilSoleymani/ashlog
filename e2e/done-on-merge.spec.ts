import { POLLED, reviewBoard } from "./done-on-merge.ts";
import { expect, test } from "./fixtures.ts";

// Done on merge (#203): with the board setting off a merge moves nothing; with
// it on, the open board shows the issue move to Done, as GitHub.

test("a merged pull request moves an In review issue to Done, unless the board says no", async ({
  page,
  board,
  ashlog,
  github,
}) => {
  test.slow();
  const { repos, first, second, mergeOn } = await reviewBoard(ashlog, github, board);
  const issue = (key: string) =>
    ashlog.api<{ status: string; pullRequests: string[] }>("GET", `/issues/${key}`);

  await page.goto(`/settings?board=${board.key}`);
  const toggle = page.getByLabel("Move issues to Done on merge");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).toBeEnabled();
  await page.reload();
  await expect(toggle).not.toBeChecked();

  await mergeOn(repos[0], first);
  await expect.poll(async () => (await issue(first)).pullRequests, POLLED).toHaveLength(1);
  expect((await issue(first)).status).toBe("In review");

  await toggle.check();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();

  await page.goto(`/b/${board.key}/list?issue=${second}`);
  const panel = page.getByRole("complementary", { name: `Issue ${second}` });
  await panel.getByRole("tab", { name: "History" }).click();
  await mergeOn(repos[1], second);
  // The move arrives by itself, through live updates.
  const moved = panel.getByRole("listitem").filter({ hasText: "moved it" });
  await expect(moved.filter({ hasText: "GitHub" })).toHaveCount(1, POLLED);
  expect((await issue(second)).status).toBe("Done");
  expect((await issue(first)).status).toBe("In review");
});
