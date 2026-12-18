// GitHub token connections (#197): the empty state, a write token refused, a
// fine-grained connection, a classic one with the red banner and an expiry
// warning, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DAY = 24 * 60 * 60 * 1000;

test("GitHub connections in light and dark", async ({ page, github }, testInfo) => {
  github.addRepo("proof-octo/game");
  github.addRepo("proof-octo/ashlog");
  github.addToken("github_pat_proof_read", {
    login: "proof-octo",
    expiresAt: new Date(Date.now() + 5 * DAY),
    repos: ["proof-octo/game", "proof-octo/ashlog"],
  });
  github.addToken("github_pat_proof_write", {
    login: "proof-octo",
    expiresAt: new Date(Date.now() + 60 * DAY),
    repos: ["proof-octo/game"],
    permissions: { push: true },
  });
  github.addToken("ghp_proof_classic", { login: "proof-studio", repos: ["proof-octo/game"] });

  await page.goto("/settings");
  const section = page.getByRole("region", { name: "GitHub connections" });
  await section.scrollIntoViewIfNeeded();
  await section.getByRole("button", { name: "Add token connection" }).click();
  const form = section.getByRole("form", { name: "New GitHub connection" });
  await form.getByLabel("Personal access token").fill("github_pat_proof_write");
  await form.getByRole("button", { name: "Add connection" }).click();
  await expect(form.getByRole("alert")).toContainText("can write");
  await shot(page, testInfo, "01-write-token-refused-light");

  await form.getByLabel("Personal access token").fill("github_pat_proof_read");
  await form.getByRole("button", { name: "Add connection" }).click();
  const fine = section.getByRole("listitem", { name: "proof-octo token" });
  await expect(fine).toContainText("expires in 5 days");

  await section.getByRole("button", { name: "Add token connection" }).click();
  await form.getByLabel("Personal access token").fill("ghp_proof_classic");
  await form.getByRole("button", { name: "Add connection" }).click();
  const classic = section.getByRole("listitem", { name: "proof-studio token" });
  await expect(classic.getByRole("alert")).toContainText("Not recommended");
  await shot(page, testInfo, "02-connections-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "03-connections-dark");

  await classic.getByRole("button", { name: "Replace token" }).click();
  await expect(classic.getByLabel("New token")).toBeVisible();
  await shot(page, testInfo, "04-replace-token-dark");
});
