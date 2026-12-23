import { expect, test } from "./fixtures.ts";

// GitHub connection health (#208): Settings shows the last sync, then the error
// once the token is revoked, then the recovery after it is replaced, all against
// the worker's fake GitHub. Watching a repo makes the server poll it within 10
// seconds, so the test does not wait for a repo's next minute.

const DAY = 24 * 60 * 60 * 1000;
const POLL = { timeout: 25_000 };

test("shows a connection's sync, its failure and its recovery", async ({
  page,
  board,
  ashlog,
  github,
}) => {
  test.setTimeout(120_000);
  const owner = `e2e-health-${board.key.toLowerCase()}`;
  const repos = [`${owner}/game`, `${owner}/tools`];
  for (const repo of repos) github.addRepo(repo);
  const info = { login: owner, expiresAt: new Date(Date.now() + 60 * DAY), repos };
  github.addToken(`github_pat_${owner}`, info);
  github.addToken(`github_pat_${owner}_new`, info);
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });

  await page.goto(`/settings?board=${board.key}`);
  const row = page
    .getByRole("region", { name: "GitHub connections" })
    .getByRole("listitem", { name: `${owner} token` });
  await expect(row).toContainText("Not synced yet");
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo: repos[0] });
  await expect(row).toContainText("Last synced", { timeout: 45_000 });
  await expect(row.getByRole("alert")).toHaveCount(0);

  github.revokeToken(`github_pat_${owner}`);
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo: repos[1] });
  await expect(row.getByRole("alert")).toContainText("GitHub refused the token", POLL);
  await expect(row.getByRole("alert")).toContainText("Failing since");

  await row.getByRole("button", { name: "Replace token" }).click();
  await row.getByLabel("New token").fill(`github_pat_${owner}_new`);
  await row.getByRole("button", { name: "Replace token" }).click();
  await expect(row.getByRole("alert")).toHaveCount(0, POLL);
  await expect(row).toContainText("Last synced");
});

test("offers the GitHub connection failing event on a new channel, off by default", async ({
  page,
  board,
}) => {
  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Notification channels" });
  await section.getByRole("button", { name: "Add channel" }).click();
  const form = section.getByRole("form", { name: "New channel" });
  for (const kind of ["webhook", "discord", "telegram"]) {
    await form.getByLabel("Kind").selectOption(kind);
    await expect(form.getByLabel("GitHub connection failing")).not.toBeChecked();
  }
  await form.getByLabel("Name").fill("Phone");
  await form.getByLabel("Bot token").fill("12345678:ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  await form.getByLabel("Chat id").fill("@ashlog_alerts");
  await form.getByLabel("GitHub connection failing").check();
  await form.getByRole("button", { name: "Add channel" }).click();
  await expect(section.getByRole("listitem", { name: "Phone" })).toContainText(
    "Run dead, GitHub connection failing",
  );
});
