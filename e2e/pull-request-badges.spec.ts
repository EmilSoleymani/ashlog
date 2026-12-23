import { expect, startRun, test } from "./fixtures.ts";

// Linked pull requests on the issue page, cards and list rows, and the Needs
// rework view across boards (#206), all arriving over the open board's stream.

const DAY = 24 * 60 * 60 * 1000;
/** A newly watched repo is polled within 10 seconds. */
const POLL = { timeout: 30_000 };

test("shows a sent-back pull request on every view, until its connection goes", async ({
  page,
  board,
  ashlog,
  github,
}) => {
  test.setTimeout(90_000);
  const owner = `badges-${board.key.toLowerCase()}`;
  const repo = `${owner}/game`;
  const url = `https://github.com/${repo}/pull/1`;
  const [issue] = board.issues as [string];
  const run = await startRun(ashlog, `${owner}-loop`);
  github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [repo],
  });
  github.addPull(repo, {
    number: 1,
    title: `${issue} Token field`,
    body: `Adds it.\n\nAshlog-Run: ${run.id}`,
    head: { ref: "token", sha: "sha1" },
    user: { login: owner },
    html_url: url,
  });
  github.addStatus(repo, "sha1", { context: "ci/unit", state: "failure" });
  github.addReview(repo, 1, {
    state: "CHANGES_REQUESTED",
    user: { login: "rev" },
    body: "Handle the **empty** token.",
    html_url: `${url}#review-1`,
    submitted_at: new Date().toISOString(),
  });
  const connection = await ashlog.api<{ id: number }>("POST", "/github/connections", {
    token: `github_pat_${owner}`,
  });

  // The board is open before Ashlog knows the pull request, so the badges come live.
  await page.goto(`/b/${board.key}/board`);
  const card = page.getByRole("listitem", { name: new RegExp(`^${issue} `) });
  await expect(card).toBeVisible();
  await expect(card).not.toContainText("PR");
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  await expect(card).toContainText("Needs rework", POLL);
  await expect(card).toContainText("1 PR, CI failing, statuses only");

  await page.goto(`/b/${board.key}/list?issue=${issue}`);
  const row = page.getByRole("listitem", { name: new RegExp(`^${issue} `) }).first();
  await expect(row).toContainText("Needs rework");
  await expect(row).toContainText("1 PR, CI failing, statuses only");
  const panel = page.getByRole("complementary", { name: `Issue ${issue}` });
  await expect(panel.getByLabel("Fields")).toContainText("Needs rework");
  const pull = panel.getByRole("listitem", { name: `${repo}#1` });
  await expect(pull.getByRole("link")).toHaveAttribute("href", url);
  for (const text of ["Open", "Changes requested", "CI failing", "statuses only", "ci/unit"]) {
    await expect(pull).toContainText(text);
  }
  await expect(pull).toContainText(`${owner}-loop`);
  await expect(pull).not.toContainText("not synced");

  // Without a connection Ashlog keeps what it knew, and says since when.
  await ashlog.api("DELETE", `/github/connections/${connection.id}`);
  await expect(pull).toContainText("not synced since");
  await expect(pull).toContainText("Changes requested");
  await expect(row).toContainText("not synced");

  // Another board is current, and the view still lists it.
  const other = `${board.key}B`;
  await ashlog.api("POST", "/boards", { key: other, name: "Other board" });
  await page.goto(`/b/${other}/list`);
  await page
    .getByRole("navigation", { name: "All boards" })
    .getByRole("link", { name: /Needs rework/ })
    .click();
  await expect(page).toHaveURL(/\/needs-rework$/);
  const item = page
    .getByRole("list", { name: "Issues that need rework" })
    .getByRole("listitem", { name: new RegExp(`^${issue} `) });
  await expect(item).toContainText("Handle the empty token.");
  await expect(item).toContainText("rev requested changes");
  await item.getByRole("link", { name: new RegExp(issue) }).click();
  await expect(page.getByRole("dialog", { name: `Issue ${issue}` })).toBeVisible();
});
