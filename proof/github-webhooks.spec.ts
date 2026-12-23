// Optional webhooks of a GitHub App connection (#209): off, the public URL
// form, the setup steps with the secret, waiting for the first delivery, and
// the last delivery, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { connectApp, deliver } from "../e2e/github-app-setup.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("GitHub webhooks in light and dark", async ({ page, ashlog, github }, testInfo) => {
  const repo = "proof-hooks/game";
  await connectApp(ashlog, github, "proof-hooks", [repo]);

  await page.goto("/settings");
  const row = page.getByRole("listitem", { name: "proof-hooks app" });
  const webhooks = row.getByRole("region", { name: "Webhooks" });
  await expect(webhooks.getByRole("button", { name: "Set up webhooks" })).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "01-webhooks-off-light");

  await webhooks.getByRole("button", { name: "Set up webhooks" }).click();
  const url = webhooks.getByLabel("Public URL");
  await url.fill("http://ashlog.example.com");
  await webhooks.getByRole("button", { name: "Turn on webhooks" }).click();
  await expect(webhooks.getByRole("alert")).toContainText("https://");
  await shot(page, testInfo, "02-public-url-refused-light");

  await url.fill("https://ashlog.example.com");
  await webhooks.getByRole("button", { name: "Turn on webhooks" }).click();
  const secretField = webhooks.getByRole("textbox", { name: "Webhook secret" });
  await expect(secretField).toBeVisible();
  await expect(webhooks).toContainText("No delivery yet");
  await webhooks.getByRole("button", { name: "Done" }).scrollIntoViewIfNeeded();
  await shot(page, testInfo, "03-setup-steps-with-secret-light");
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "04-setup-steps-with-secret-dark");

  const secret = await secretField.inputValue();
  await webhooks.getByRole("button", { name: "Done" }).click();
  const payload = { repository: { full_name: repo }, pull_request: { number: 7 } };
  expect((await deliver(ashlog, github, "pull_request", payload, secret)).status).toBe(202);
  await expect(webhooks).toContainText("Last delivery: pull_request", { timeout: 10_000 });
  await shot(page, testInfo, "05-last-delivery-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await shot(page, testInfo, "06-last-delivery-light");
});
