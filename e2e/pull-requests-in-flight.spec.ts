import { expect, startRun, test } from "./fixtures.ts";

// PRs in flight (#207): open pull requests on watched repos grouped by agent, with
// an Unlinked group, and "Link to issue" moving one into its agent's group.

const DAY = 24 * 60 * 60 * 1000;

test("groups open pull requests by agent and links an unlinked one to an issue", async ({
  page,
  board,
  ashlog,
  github,
}) => {
  test.setTimeout(90_000);
  const owner = `flight-${board.key.toLowerCase()}`;
  const repo = `${owner}/game`;
  const agent = `${owner}-loop`;
  const run = await startRun(ashlog, agent);
  github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [repo],
  });
  const [first, second] = board.issues as [string, string];
  const pull = (number: number, title: string, extra: Record<string, unknown> = {}) =>
    github.addPull(repo, {
      number,
      title,
      body: `Ashlog-Run: ${run.id}`,
      head: { ref: `branch-${number}`, sha: `sha${number}` },
      user: { login: owner },
      created_at: new Date().toISOString(),
      ...extra,
    });
  pull(1, `${first} Linked by its key`);
  pull(2, "Nothing names an issue");
  pull(3, "Closed work", { state: "closed", merged_at: new Date().toISOString() });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  await expect
    .poll(
      async () =>
        (await ashlog.api<{ unlinked: unknown[] }>("GET", "/pull-requests/in-flight")).unlinked
          .length,
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0);

  await page.goto("/pull-requests");
  await expect(page.getByRole("heading", { name: "PRs in flight" })).toBeVisible();
  const mine = page.getByRole("region", { name: agent });
  await expect(mine.getByRole("listitem", { name: `${repo}#1` })).toContainText(first);
  const unlinked = page.getByRole("region", { name: "Unlinked" });
  await expect(unlinked.getByRole("listitem", { name: `${repo}#2` })).toBeVisible();
  // A merged pull request is no longer in flight.
  await expect(page.getByRole("listitem", { name: `${repo}#3` })).toHaveCount(0);

  // Reachable from the sidebar.
  await page.goto("/roster");
  await page.getByRole("link", { name: "PRs in flight" }).click();
  await expect(page).toHaveURL("/pull-requests");

  await unlinked.getByRole("button", { name: `Link ${repo}#2 to issue` }).click();
  await unlinked.getByRole("textbox", { name: `Link ${repo}#2 to issue` }).fill(second);
  await unlinked.getByRole("button", { name: new RegExp(second) }).click();
  await expect(mine.getByRole("listitem", { name: `${repo}#2` })).toContainText(second);
  await expect(page.getByRole("listitem", { name: `${repo}#2` })).toHaveCount(1);
  const open = await ashlog.api<{ unlinked: { number: number }[] }>(
    "GET",
    "/pull-requests/in-flight",
  );
  expect(open.unlinked.some((p) => p.number === 2)).toBe(false);
});
