// Write-back (#212): the toggles off on an App connection, the missing
// permission once they are on, and approved, in light and dark; then a token
// connection GitHub refused.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("GitHub write-back in light and dark", async ({ page, ashlog, board, github }, testInfo) => {
  test.setTimeout(90_000);
  const owner = "proof-writes";
  github.login = owner;
  github.addRepo(`${owner}/game`);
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
  await row.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "01-write-back-off-light");

  await comments.click();
  await expect(statuses).toBeEnabled();
  await statuses.click();
  await expect(row.getByRole("alert")).toContainText("may not set commit statuses yet");
  await row.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "02-permission-missing-light");
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "03-permission-missing-dark");

  const opened = page.waitForEvent("popup");
  await row.getByRole("link", { name: "Change permissions on GitHub" }).click();
  const popup = await opened;
  await expect(popup.locator("body")).toContainText("approved");
  await popup.close();
  await row.getByRole("button", { name: "Check install" }).click();
  await expect(row.getByRole("alert")).toHaveCount(0);
  await expect(comments).toBeChecked();
  await shot(page, testInfo, "04-permission-approved-dark");

  // A read-only token with a toggle on: GitHub refuses the first comment.
  const reader = "proof-reader";
  const repo = `${reader}/site`;
  github.addRepo(repo);
  github.addPull(repo, {
    number: 8,
    title: `${board.issues[0]} Sign in`,
    head: { ref: "work", sha: "proof8" },
  });
  github.addToken("github_pat_proof_reader", {
    login: reader,
    expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
    repos: [repo],
  });
  const { id } = await ashlog.api<{ id: number }>("POST", "/github/connections", {
    token: "github_pat_proof_reader",
  });
  await ashlog.api("PATCH", `/github/connections/${id}/write-back`, { comments: true });
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  const token = section.getByRole("listitem", { name: `${reader} token` });
  await expect(async () => {
    await page.reload();
    await expect(token.getByRole("alert")).toContainText("refused to let this token comment", {
      timeout: 1_500,
    });
  }).toPass({ timeout: 40_000 });
  await token.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "05-token-refused-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await shot(page, testInfo, "06-token-refused-light");
});
