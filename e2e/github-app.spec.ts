import { expect, test } from "./fixtures.ts";

// GitHub App connections (#198): create the App with the manifest flow, come
// back with GitHub's code, install it and see its repos, all against the
// worker's fake GitHub, which plays GitHub's App pages.

test("creates and installs a GitHub App connection", async ({ page, github }) => {
  github.login = "e2e-apps";
  github.addRepo("e2e-apps/game");

  await page.goto("/settings");
  const section = page.getByRole("region", { name: "GitHub connections" });
  await section.getByRole("button", { name: "Create GitHub App" }).click();
  const form = section.getByRole("form", { name: "New GitHub App" });
  await expect(form.getByLabel("My personal account")).toBeChecked();
  await form.getByRole("button", { name: "Continue on GitHub" }).click();

  // The fake creates the App and sends the browser back with a code.
  await expect(page).toHaveURL(/\/settings$/);
  const row = section.getByRole("listitem", { name: "e2e-apps app" });
  await expect(row).toContainText("GitHub App");
  await expect(row).toContainText("Not installed");
  await expect(row).toContainText("Install the App on GitHub");

  await row.getByRole("link", { name: "Install on GitHub" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(row).toContainText("1 repo");
  await expect(row).not.toContainText("Not installed");
  await expect(row.getByRole("link", { name: "Change repos on GitHub" })).toBeVisible();
});

test("refuses a used or unknown setup link", async ({ page }) => {
  await page.goto("/settings/github-app?code=abc&state=nope");
  await expect(page.getByRole("alert")).toContainText("already used or is unknown");
  await page.getByRole("link", { name: "Back to Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
});
