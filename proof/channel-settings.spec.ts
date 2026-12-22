// Notification channels (#156): add a channel, the signing secret shown once,
// a test send with its recent attempts, editing, rotating the secret, and a refusal shown in place.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("notification channels in light and dark", async ({ page, board, ashlog }, testInfo) => {
  await ashlog.api("POST", `/boards/${board.key}/channels`, {
    kind: "telegram",
    name: "Phone",
    events: ["question_asked"],
    secret: "12345678:ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    chatId: "@ashlog_alerts",
  });
  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Notification channels" });
  await expect(section.getByRole("listitem", { name: "Phone" })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await shot(page, testInfo, "01-channels-light");

  await section.getByRole("button", { name: "Add channel" }).click();
  const form = section.getByRole("form", { name: "New channel" });
  await form.getByLabel("Kind").selectOption("webhook");
  await form.getByLabel("Name").fill("Home hook");
  await form.getByLabel("Webhook URL").fill("https://127.0.0.1:9/ashlog");
  await form.getByRole("button", { name: "Add channel" }).click();
  await expect(form.getByRole("alert")).toContainText("private");
  await shot(page, testInfo, "02-private-address-refused-light");

  await section.getByLabel(/Allow private addresses/).check();
  await form.getByRole("button", { name: "Add channel" }).click();
  const reveal = section.getByRole("region", { name: "New signing secret" });
  await expect(reveal.getByLabel("Signing secret")).toHaveValue(/^ashsig_/);
  await shot(page, testInfo, "03-signing-secret-once-light");
  await reveal.getByRole("button", { name: "Done" }).click();

  await useDarkTheme(page);
  const hook = section.getByRole("listitem", { name: "Home hook" });
  await hook.getByRole("button", { name: "Send test" }).click();
  await expect(hook.getByRole("status")).toContainText("Test message failed");
  await expect(hook.getByRole("table")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "04-test-and-attempts-dark");

  await hook.getByRole("button", { name: "Edit" }).click();
  await section.getByRole("form", { name: "Edit Home hook" }).getByLabel("Run dead").uncheck();
  await shot(page, testInfo, "05-edit-dark");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(hook).toContainText("New questions, Run stale");
  await shot(page, testInfo, "06-edited-dark");

  await hook.getByRole("button", { name: "Rotate signing secret" }).click();
  await expect(reveal.getByLabel("Signing secret")).toHaveValue(/^ashsig_/);
  await shot(page, testInfo, "07-rotated-secret-once-dark");
});
