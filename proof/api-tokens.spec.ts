// Settings: API tokens (#153). The list with its expiry warnings, the create
// dialog with a required expiry, the secret shown once, revoking with a
// confirmation, the read-only view, and (#176) Revoke disabled on the last
// full-access person token.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("api tokens in light and dark", async ({ page, ashlog }, testInfo) => {
  const make = (body: object) => ashlog.api<{ secret: string }>("POST", "/tokens", body);
  await make({ kind: "person", name: "Old laptop", expiresInDays: null });
  await make({ kind: "agent", name: "Builder", agent: "builder", expiresInDays: 3 });
  const reader = await make({ kind: "person", name: "Dashboard", readOnly: true });

  await page.goto("/settings");
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "Old laptop" })).toContainText("Never expires");
  await expect(rows.filter({ hasText: "Builder" })).toContainText("Expires soon");
  await expect(rows.filter({ hasText: "Dashboard" })).toContainText("Read-only");
  await shot(page, testInfo, "01-tokens-light");

  await page.getByRole("button", { name: "New token" }).click();
  const form = page.getByRole("dialog", { name: "New API token" });
  await form.getByLabel("Name").fill("Claude on my laptop");
  await form.getByLabel("Expires").selectOption("never");
  await expect(form.getByRole("alert")).toBeVisible();
  await shot(page, testInfo, "02-create-never-warning-light");

  await form.getByLabel("Expires").selectOption("90");
  await form.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("dialog", { name: "Copy your new token" });
  await expect(shown.getByLabel("New token")).toHaveValue(/^ashlog_/);
  await shot(page, testInfo, "03-secret-shown-once-light");
  await shown.getByRole("button", { name: "Done" }).click();
  await expect(rows.filter({ hasText: "Claude on my laptop" })).toBeVisible();

  await rows
    .filter({ hasText: "Old laptop" })
    .getByRole("button", { name: "Revoke Old laptop" })
    .click();
  const confirm = page.getByRole("dialog", { name: "Revoke token" });
  await expect(confirm).toContainText("cannot be undone");
  await shot(page, testInfo, "04-revoke-confirm-light");
  await confirm.getByRole("button", { name: "Revoke token" }).click();
  await expect(rows.filter({ hasText: "Old laptop" })).toHaveCount(0);
  await shot(page, testInfo, "05-after-revoke-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "06-tokens-dark");

  await page.getByRole("button", { name: "New token" }).click();
  await form.getByLabel("Name").fill("CI");
  await form.getByLabel("Agent token").check();
  await form.getByLabel("Agent name").fill("ci-runner");
  await form.getByRole("button", { name: "Create token" }).click();
  await expect(shown.getByLabel("New token")).toHaveValue(/^ashlog_/);
  await shot(page, testInfo, "07-secret-shown-once-dark");
  await shown.getByRole("button", { name: "Done" }).click();

  // A read-only browser session lists tokens but cannot make or revoke them.
  await page.context().request.post("/session", { data: { token: reader.secret } });
  await page.reload();
  await expect(page.getByText("signed in with a read-only token")).toBeVisible();
  await expect(page.getByRole("button", { name: "New token" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "Dashboard" })).toContainText("This browser");
  await shot(page, testInfo, "08-read-only-dark");
});

test("the last full-access person token in light and dark", async ({ page, ashlog }, testInfo) => {
  type Listed = { id: number; name: string; kind: string; readOnly: boolean };
  const { tokens } = await ashlog.api<{ tokens: Listed[] }>("GET", "/tokens");
  for (const t of tokens) {
    if (t.kind === "person" && !t.readOnly && t.name !== "First token") {
      await ashlog.api("POST", `/tokens/${t.id}/revoke`);
    }
  }
  await ashlog.api("POST", "/tokens", { kind: "person", name: "Phone", readOnly: true });

  await page.goto("/settings");
  const row = page.getByRole("row").filter({ hasText: "First token" });
  await expect(row.getByRole("button", { name: "Revoke First token" })).toBeDisabled();
  await expect(row).toContainText("Your last full-access person token");
  await shot(page, testInfo, "01-last-token-disabled-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "02-last-token-disabled-dark");

  await ashlog.api("POST", "/tokens", { kind: "person", name: "Spare laptop" });
  await page.reload();
  await expect(row.getByRole("button", { name: "Revoke First token" })).toBeEnabled();
  await shot(page, testInfo, "03-enabled-once-another-exists-dark");
});
