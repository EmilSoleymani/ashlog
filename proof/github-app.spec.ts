// GitHub App connections (#198): the create form, the App back from GitHub
// before and after its install, and a refused setup link, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("GitHub App connections in light and dark", async ({ page, github }, testInfo) => {
  github.login = "proof-apps";
  github.addRepo("proof-apps/game");
  github.addRepo("proof-apps/ashlog");

  await page.goto("/settings");
  const section = page.getByRole("region", { name: "GitHub connections" });
  await section.scrollIntoViewIfNeeded();
  await section.getByRole("button", { name: "Create GitHub App" }).click();
  const form = section.getByRole("form", { name: "New GitHub App" });
  await form.getByLabel("An organization").check();
  await expect(form.getByLabel("Organization login")).toBeVisible();
  await shot(page, testInfo, "01-create-app-form-light");

  await form.getByLabel("My personal account").check();
  await form.getByRole("button", { name: "Continue on GitHub" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  const row = section.getByRole("listitem", { name: "proof-apps app" });
  await expect(row).toContainText("Not installed");
  await row.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "02-app-not-installed-light");

  await row.getByRole("link", { name: "Install on GitHub" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(row).toContainText("2 repos");
  await row.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "03-app-installed-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await row.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "04-app-installed-dark");

  await page.goto("/settings/github-app?code=used&state=used");
  await expect(page.getByRole("alert")).toContainText("already used");
  await shot(page, testInfo, "05-setup-link-refused-dark");
});
