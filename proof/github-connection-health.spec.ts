// GitHub connection health (#208): a connection that syncs beside one that lost
// a repo and one whose token was revoked, the recovery after replacing the
// token, and the new channel event, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;
const POLL = { timeout: 45_000 };

test("GitHub connection health in light and dark", async ({
  page,
  board,
  ashlog,
  github,
}, testInfo) => {
  test.setTimeout(240_000);
  const owners = ["health-ok", "health-lost", "health-revoked"];
  const expiresAt = new Date(Date.now() + 60 * DAY);
  for (const login of owners) {
    const repos = [`${login}/game`, `${login}/tools`];
    for (const repo of repos) github.addRepo(repo);
    github.addToken(`github_pat_${login}`, { login, expiresAt, repos });
    await ashlog.api("POST", "/github/connections", { token: `github_pat_${login}` });
  }
  const watch = (repo: string) =>
    ashlog.api("POST", `/boards/${board.key}/repos`, { repo }).then(() => undefined);

  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "GitHub connections" });
  const row = (login: string) => section.getByRole("listitem", { name: `${login} token` });
  await expect(row("health-ok")).toContainText("Not synced yet");
  await row("health-revoked").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "01-not-synced-yet-light");

  for (const login of owners) await watch(`${login}/game`);
  for (const login of owners) await expect(row(login)).toContainText("Last synced", POLL);
  await row("health-revoked").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "02-all-synced-light");

  github.addToken("github_pat_health-lost", {
    login: "health-lost",
    expiresAt,
    repos: ["health-lost/game"],
  });
  github.revokeToken("github_pat_health-revoked");
  // A newly watched repo is polled within 10 seconds, sooner than the first one's next minute.
  await watch("health-lost/tools");
  await watch("health-revoked/tools");
  await expect(row("health-lost").getByRole("alert")).toContainText("health-lost/tools", POLL);
  await expect(row("health-revoked").getByRole("alert")).toContainText("refused the token", POLL);
  await expect(row("health-ok").getByRole("alert")).toHaveCount(0);
  await row("health-revoked").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "03-failing-light");
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await row("health-revoked").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-failing-dark");

  github.addToken("github_pat_health-new", {
    login: "health-revoked",
    expiresAt,
    repos: ["health-revoked/game", "health-revoked/tools"],
  });
  const revoked = row("health-revoked");
  await revoked.getByRole("button", { name: "Replace token" }).click();
  await revoked.getByLabel("New token").fill("github_pat_health-new");
  await revoked.getByRole("button", { name: "Replace token" }).click();
  await expect(revoked.getByRole("alert")).toHaveCount(0, POLL);
  await row("health-revoked").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "05-recovered-dark");

  const channels = page.getByRole("region", { name: "Notification channels" });
  await channels.getByRole("button", { name: "Add channel" }).click();
  const form = channels.getByRole("form", { name: "New channel" });
  await expect(form.getByLabel("GitHub connection failing")).not.toBeChecked();
  await shot(page, testInfo, "06-channel-event-off-by-default-dark");
});
