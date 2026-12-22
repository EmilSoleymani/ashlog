import { expect, test } from "./fixtures.ts";

// CI reporting (#210): turn Report CI failures on with an ignore list, see the
// fine-grained token warning, and see a second board refused for the same repo.

const DAY = 24 * 60 * 60 * 1000;

test("turns CI reporting on for one board per repo", async ({ page, board, ashlog, github }) => {
  const owner = `e2e-ci-${board.key.toLowerCase()}`;
  const repo = `${owner}/game`;
  github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: [repo],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  const other = `${board.key}B`;
  await ashlog.api("POST", "/boards", { key: other, name: "Other board" });
  for (const key of [board.key, other]) await ashlog.api("POST", `/boards/${key}/repos`, { repo });

  await page.goto(`/settings?board=${board.key}`);
  const row = page
    .getByRole("region", { name: "Watched repos" })
    .getByRole("listitem", { name: repo });
  const toggle = row.getByLabel("Report CI failures");
  await expect(toggle).not.toBeChecked();
  await expect(row.getByRole("note")).toHaveText(
    "Only commit statuses are visible, so GitHub Actions failures won't be reported. Use a GitHub App connection.",
  );
  await toggle.check();
  await expect(toggle).toBeChecked();
  await row.getByLabel("Ignored checks").fill("codecov/*, lint");
  await row.getByRole("button", { name: "Save ignored checks" }).click();
  await expect
    .poll(() => ashlog.api("GET", `/boards/${board.key}/repos`))
    .toEqual({
      repos: [expect.objectContaining({ repo, reportCi: true, ciIgnore: ["codecov/*", "lint"] })],
    });

  await page.goto(`/settings?board=${other}`);
  const otherRow = page
    .getByRole("region", { name: "Watched repos" })
    .getByRole("listitem", { name: repo });
  await otherRow.getByLabel("Report CI failures").click();
  await expect(otherRow).toContainText(
    `Board ${board.key} already reports CI failures for ${repo}.`,
  );
  await expect(otherRow.getByLabel("Report CI failures")).not.toBeChecked();
});
