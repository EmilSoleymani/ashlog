import { expect, test } from "./fixtures.ts";

// Linking and unlinking a pull request by hand in the issue view (#202).

test("link a pull request by its URL and unlink it", async ({ page, board, ashlog, github }) => {
  const owner = `pulls-${board.key.toLowerCase()}`;
  const repo = `${owner}/game`;
  github.addRepo(repo);
  github.addToken(`github_pat_${owner}`, {
    login: owner,
    expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
    repos: [repo],
  });
  await ashlog.api("POST", "/github/connections", { token: `github_pat_${owner}` });
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });
  const issue = board.issues[0] as string;
  await page.goto(`/b/${board.key}/list?issue=${issue}`);
  const panel = page.getByRole("complementary", { name: `Issue ${issue}` });
  const pulls = panel.getByRole("region", { name: "Pull requests" });

  // A repo the board does not watch is refused next to the field.
  await pulls.getByRole("button", { name: "Link pull request" }).click();
  const field = pulls.getByRole("textbox", { name: "Pull request URL" });
  await field.fill("https://github.com/someone/else/pull/3");
  await pulls.getByRole("button", { name: "Link", exact: true }).click();
  await expect(pulls.getByRole("alert")).toContainText("does not watch someone/else");

  const url = `https://github.com/${repo}/pull/12`;
  await field.fill(url);
  await field.press("Enter");
  await expect(pulls.getByRole("link", { name: `${repo}#12` })).toHaveAttribute("href", url);
  await expect(field).toHaveCount(0);

  await pulls.getByRole("button", { name: `Unlink ${repo}#12` }).click();
  await expect(pulls.getByRole("link")).toHaveCount(0);

  await panel.getByRole("tab", { name: "History" }).click();
  const history = panel.getByRole("tabpanel", { name: "History" });
  await expect(history).toContainText("unlinked a pull request");
});
