// Linked pull requests on the issue page, cards and list rows, and the Needs
// rework view (#206): nothing yet, then every state side by side, and what a
// broken connection leaves, in light and dark.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;
const POLL = { timeout: 25_000 };

test("Linked pull requests and Needs rework in light and dark", async ({
  page,
  board,
  ashlog,
  github,
}, testInfo) => {
  test.setTimeout(120_000);
  const owner = `proof-badges-${board.key.toLowerCase()}`;
  const [game, site] = [`${owner}/game`, `${owner}/site`] as const;
  const [first, second, loose] = board.issues as [string, string, string];
  const expiresAt = new Date(Date.now() + 60 * DAY);
  for (const repo of [game, site]) github.addRepo(repo);
  // One fine-grained token (statuses only) and one classic token, each with a repo.
  const tokens = [
    [`github_pat_${owner}`, game],
    [`ghp_${owner}`, site],
  ] as const;
  const connections: number[] = [];
  for (const [token, repo] of tokens) {
    github.addToken(token, { login: owner, expiresAt, repos: [repo] });
    const { id } = await ashlog.api<{ id: number }>("POST", "/github/connections", { token });
    connections.push(id);
  }
  const run = await startRun(ashlog, "night-loop");
  const add = (repo: string, number: number, title: string, fields: object = {}) =>
    github.addPull(repo, {
      number,
      title,
      head: { ref: `branch-${number}`, sha: `sha${number}` },
      user: { login: "octo" },
      ...fields,
    });
  const status = (number: number, state: string) =>
    github.addStatus(game, `sha${number}`, { context: "ci/unit", state });
  const check = (number: number, conclusion: string | null) =>
    github.addCheckRun(site, `sha${number}`, {
      name: "e2e",
      status: conclusion ? "completed" : "in_progress",
      conclusion,
    });
  const review = (repo: string, number: number, state: string, body: string) =>
    github.addReview(repo, number, {
      state,
      body,
      user: { login: "rev" },
      html_url: `https://github.com/${repo}/pull/${number}#review`,
      submitted_at: new Date().toISOString(),
    });
  const trailer = { body: `Ashlog-Run: ${run.id}` };
  add(game, 1, `${first} Add the token field`, trailer);
  status(1, "failure");
  review(game, 1, "CHANGES_REQUESTED", "Handle the **empty** token, and add a test for it.");
  add(site, 2, `${first} Document the token field`, { ...trailer, draft: true });
  check(2, null);
  const closed = { state: "closed", closed_at: new Date().toISOString() };
  add(site, 3, `${first} Spike`, { ...closed, merged_at: new Date().toISOString() });
  add(site, 4, `${second} Keep the session`);
  check(4, "success");
  review(site, 4, "APPROVED", "");
  add(game, 5, `${loose} Fix the footer`);
  status(5, "pending");

  await page.goto("/needs-rework");
  await expect(page.getByText("Nothing needs rework")).toBeVisible();
  await shot(page, testInfo, "01-nothing-needs-rework-light");

  for (const repo of [game, site]) await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  await page.goto(`/b/${board.key}/board`);
  const card = (key: string) => page.getByRole("listitem", { name: new RegExp(`^${key} `) });
  await expect(card(first)).toContainText("Needs rework", POLL);
  await expect(card(first)).toContainText("3 PRs, CI failing", POLL);
  await expect(card(second)).toContainText("1 PR, CI passing", POLL);
  await expect(card(loose)).toContainText("1 PR, CI pending", POLL);
  await shot(page, testInfo, "02-cards-light");

  await page.goto(`/b/${board.key}/list?issue=${first}`);
  const panel = page.getByRole("complementary", { name: `Issue ${first}` });
  const pulls = panel.getByRole("region", { name: "Pull requests" });
  await expect(pulls.getByRole("listitem", { name: `${site}#3` })).toContainText("Merged");
  await expect(pulls.getByRole("listitem", { name: `${game}#1` })).toContainText("statuses only");
  await shot(page, testInfo, "03-list-and-issue-light");
  await pulls.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-issue-pull-requests-light");

  await page.goto("/needs-rework");
  const item = page.getByRole("listitem", { name: new RegExp(`^${first} `) });
  await expect(item).toContainText("rev requested changes");
  await shot(page, testInfo, "05-needs-rework-light");
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "06-needs-rework-dark");

  // The fine-grained connection is removed: what it synced stays, marked.
  await ashlog.api("DELETE", `/github/connections/${connections[0]}`);
  await page.goto(`/b/${board.key}/list?issue=${first}`);
  await expect(pulls).toContainText("not synced since");
  await pulls.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "07-not-synced-dark");
  await page.goto(`/b/${board.key}/board`);
  await expect(card(loose)).toContainText("not synced");
  await shot(page, testInfo, "08-cards-dark");
});
