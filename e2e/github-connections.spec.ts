import { expect, test } from "./fixtures.ts";

// GitHub token connections (#197): add a fine-grained token, see a write token
// refused, replace it with a classic token (red banner) and remove it, all
// against the worker's fake GitHub.

const DAY = 24 * 60 * 60 * 1000;

test("adds, replaces and removes a token connection", async ({ page, github }) => {
  github.addRepo("e2e-octo/game");
  github.addToken("github_pat_e2e_read", {
    login: "e2e-octo",
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: ["e2e-octo/game"],
  });
  github.addToken("github_pat_e2e_write", {
    login: "e2e-octo",
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: ["e2e-octo/game"],
    permissions: { push: true },
  });
  github.addToken("ghp_e2e_classic", { login: "e2e-octo", repos: ["e2e-octo/game"] });

  await page.goto("/settings");
  const section = page.getByRole("region", { name: "GitHub connections" });
  await section.getByRole("button", { name: "Add token connection" }).click();
  const form = section.getByRole("form", { name: "New GitHub connection" });
  await form.getByLabel("Personal access token").fill("github_pat_e2e_write");
  await form.getByRole("button", { name: "Add connection" }).click();
  await expect(form.getByRole("alert")).toContainText("can write to e2e-octo/game");

  await form.getByLabel("Personal access token").fill("github_pat_e2e_read");
  await form.getByRole("button", { name: "Add connection" }).click();
  const row = section.getByRole("listitem", { name: "e2e-octo token" });
  await expect(row).toContainText("Fine-grained token");
  await expect(row).toContainText("1 repo");
  await expect(row).toContainText("********");
  await expect(row.getByRole("alert")).toHaveCount(0);

  await row.getByRole("button", { name: "Replace token" }).click();
  await row.getByLabel("New token").fill("ghp_e2e_classic");
  await row.getByRole("button", { name: "Replace token" }).click();
  await expect(row).toContainText("Classic token");
  await expect(row.getByRole("alert")).toContainText("Not recommended");
  await expect(row).toContainText("This token never expires");

  await row.getByRole("button", { name: "Remove..." }).click();
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(row).toBeHidden();
});
