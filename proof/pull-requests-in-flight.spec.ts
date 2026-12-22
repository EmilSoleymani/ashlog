// PRs in flight (#207): open pull requests grouped by agent with an Unlinked group, the
// empty page, picking an issue for an unlinked pull request, and the pull request
// in its agent's group, in light and dark.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;

test("PRs in flight in light and dark", async ({ page, board, ashlog, github }, testInfo) => {
  test.setTimeout(90_000);
  const owner = `proof-flight-${board.key.toLowerCase()}`;
  const repo = `${owner}/game`;
  const [night, day] = [`${owner}-night`, `${owner}-day`];
  const [first, second] = board.issues as [string, string];

  await page.goto("/pull-requests");
  await expect(page.getByRole("heading", { name: "PRs in flight" })).toBeVisible();
  await expect(page.getByText("No open pull requests")).toBeVisible();
  await shot(page, testInfo, "01-empty-light");

  const nightRun = await startRun(ashlog, night);
  const dayRun = await startRun(ashlog, day);
  github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [repo],
  });
  const pull = (
    number: number,
    title: string,
    runId: number,
    extra: Record<string, unknown> = {},
  ) =>
    github.addPull(repo, {
      number,
      title,
      body: `Ashlog-Run: ${runId}`,
      head: { ref: `claude/branch-${number}`, sha: `sha${number}` },
      user: { login: owner },
      created_at: new Date(Date.now() - number * 3_600_000).toISOString(),
      ...extra,
    });
  pull(1, `${first} Sign-in form`, nightRun.id);
  pull(2, `${second} Token field`, dayRun.id, { draft: true });
  pull(3, "Tidy the build script", nightRun.id);
  github.addPull(repo, {
    number: 4,
    title: "Hand-made fix",
    body: "",
    head: { ref: "fix-typo", sha: "sha4" },
    user: { login: owner },
    created_at: new Date(Date.now() - 4 * 3_600_000).toISOString(),
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  await expect
    .poll(
      async () =>
        (await ashlog.api<{ unlinked: unknown[] }>("GET", "/pull-requests/in-flight")).unlinked
          .length,
      { timeout: 45_000 },
    )
    .toBe(2);

  await page.goto("/pull-requests");
  const unlinked = page.getByRole("region", { name: "Unlinked" });
  await expect(unlinked.getByRole("listitem", { name: `${repo}#3` })).toBeVisible();
  await expect(page.getByRole("region", { name: night }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("region", { name: day }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("Draft")).toBeVisible();
  await shot(page, testInfo, "02-grouped-light");

  await unlinked.getByRole("button", { name: `Link ${repo}#3 to issue` }).click();
  await unlinked.getByRole("textbox", { name: `Link ${repo}#3 to issue` }).fill(first);
  await expect(unlinked.getByRole("button", { name: new RegExp(first) })).toBeVisible();
  await shot(page, testInfo, "03-picking-issue-light");

  await unlinked.getByRole("button", { name: new RegExp(first) }).click();
  const nightGroup = page.getByRole("region", { name: night });
  await expect(nightGroup.getByRole("listitem", { name: `${repo}#3` })).toBeVisible();
  await expect(unlinked.getByRole("listitem", { name: `${repo}#3` })).toHaveCount(0);
  await shot(page, testInfo, "04-moved-to-agent-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(nightGroup).toBeVisible();
  await shot(page, testInfo, "05-grouped-dark");
});
