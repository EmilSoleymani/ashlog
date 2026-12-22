import { expect, test } from "./fixtures.ts";

// Write-back (#212): a person turns it on for a GitHub App connection, sees the
// permission it lacks, approves it on GitHub, and Ashlog comments on the linked
// pull request and sets its commit status, all on the worker's fake GitHub.

test("turn on write-back, approve the permission and get the comment and status", async ({
  page,
  ashlog,
  board,
  github,
}) => {
  const owner = "e2e-writes";
  const repo = `${owner}/game`;
  const issue = board.issues[0] as string;
  github.login = owner;
  github.addRepo(repo);

  await page.goto("/settings");
  const section = page.getByRole("region", { name: "GitHub connections" });
  await section.getByRole("button", { name: "Create GitHub App" }).click();
  await section.getByRole("button", { name: "Continue on GitHub" }).click();
  const row = section.getByRole("listitem", { name: `${owner} app` });
  await row.getByRole("link", { name: "Install on GitHub" }).click();
  await expect(row).toContainText("1 repo");

  const comments = row.getByRole("checkbox", { name: /Comment on linked pull requests/ });
  const statuses = row.getByRole("checkbox", { name: /commit status/ });
  await expect(comments).not.toBeChecked();
  await expect(statuses).not.toBeChecked();
  await comments.click();
  await expect(comments).toBeChecked();
  await expect(statuses).toBeEnabled();
  await statuses.click();
  await expect(row.getByRole("alert")).toContainText("may not comment on pull requests yet");
  await expect(row.getByRole("alert")).toContainText("may not set commit statuses yet");

  // The fake's permissions page changes and approves them, as the person would.
  const opened = page.waitForEvent("popup");
  await row.getByRole("link", { name: "Change permissions on GitHub" }).click();
  const popup = await opened;
  await expect(popup.locator("body")).toContainText("approved");
  await popup.close();
  await row.getByRole("button", { name: "Check install" }).click();
  await expect(row.getByRole("alert")).toHaveCount(0);

  github.addPull(repo, {
    number: 5,
    title: `${issue} Sign in`,
    head: { ref: "work", sha: "e2e5" },
  });
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  // The poller looks for a repo that is due every 10 seconds.
  await expect
    .poll(() => github.commentsOn(repo, 5).map((c) => c.body), { timeout: 25_000 })
    .toEqual([expect.stringContaining(`Ashlog: [${issue}](`)]);
  await expect
    .poll(() => github.statusesOf(repo, "e2e5").map((s) => s.context), { timeout: 5_000 })
    .toEqual([`Ashlog: ${issue}`]);
});
