// Linked pull requests in the issue view (#202): none yet, a repo the board does
// not watch refused next to the field, one linked by hand, and what a done
// hand-back brings with the repo it left out named in its comment, in light and dark.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("Linked pull requests in light and dark", async ({
  page,
  board,
  ashlog,
  github,
}, testInfo) => {
  const owner = `proof-pulls-${board.key.toLowerCase()}`;
  const [game, site] = [`${owner}/game`, `${owner}/site`];
  for (const repo of [game, site]) github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
    repos: [game, site],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  for (const repo of [game, site]) await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  const issue = board.issues[0] as string;
  await ashlog.api("PATCH", `/issues/${issue}`, {
    readiness: "ready_for_agent",
    repos: [game, site],
  });

  await page.goto(`/b/${board.key}/list?issue=${issue}`);
  const panel = page.getByRole("complementary", { name: `Issue ${issue}` });
  const pulls = panel.getByRole("region", { name: "Pull requests" });
  await expect(pulls.getByRole("button", { name: "Link pull request" })).toBeVisible();
  await pulls.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "01-none-light");

  await pulls.getByRole("button", { name: "Link pull request" }).click();
  const field = pulls.getByRole("textbox", { name: "Pull request URL" });
  await field.fill("https://github.com/someone/else/pull/3");
  await field.press("Enter");
  await expect(pulls.getByRole("alert")).toContainText("does not watch someone/else");
  await pulls.getByRole("alert").scrollIntoViewIfNeeded();
  await shot(page, testInfo, "02-unwatched-refused-light");

  await field.fill(`https://github.com/${game}/pull/11`);
  await field.press("Enter");
  await expect(pulls.getByRole("link", { name: `${game}#11` })).toBeVisible();
  await shot(page, testInfo, "03-linked-by-hand-light");

  const run = await startRun(ashlog, `${owner}-loop`, { claim: board.key });
  await run.api("POST", "/runs/hand-back", {
    outcome: "done",
    summary: "Added the token field.",
    pullRequests: [`https://github.com/${game}/pull/12`],
  });
  await expect(pulls.getByRole("link", { name: `${game}#12` })).toBeVisible();
  const comments = panel.getByRole("tabpanel", { name: "Comments" });
  await expect(comments).toContainText(`No pull request on ${site}.`);
  await comments.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-handed-back-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "05-handed-back-dark");

  await pulls.getByRole("button", { name: `Unlink ${game}#11` }).click();
  await expect(pulls.getByRole("link", { name: `${game}#11` })).toHaveCount(0);
  await pulls.getByRole("button", { name: "Link pull request" }).click();
  await field.fill("https://github.com/someone/else/pull/3");
  await field.press("Enter");
  await expect(pulls.getByRole("alert")).toBeVisible();
  await shot(page, testInfo, "06-unlinked-and-refused-dark");
});
