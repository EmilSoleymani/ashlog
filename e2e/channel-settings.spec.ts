import { expect, test } from "./fixtures.ts";

// Notification channels (#156): add a generic webhook (signing secret shown
// once), send a test, read its attempts, edit, rotate and remove it, and add a
// Telegram chat, all through the board's channel routes.

type Channel = { name: string; kind: string; events: string[]; secret: string };

// Nothing listens here, so a test message fails fast with a connection error.
const HOOK = "https://127.0.0.1:9/ashlog";

test("adds, tests, edits, rotates and removes a webhook channel", async ({
  page,
  board,
  ashlog,
}) => {
  const channels = async () =>
    (await ashlog.api<{ channels: Channel[] }>("GET", `/boards/${board.key}/channels`)).channels;
  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Notification channels" });
  await expect(section.getByText("No channels on this board yet.")).toBeVisible();

  await section.getByRole("button", { name: "Add channel" }).click();
  const form = section.getByRole("form", { name: "New channel" });
  await form.getByLabel("Kind").selectOption("webhook");
  await form.getByLabel("Name").fill("Home hook");
  await form.getByLabel("Webhook URL").fill(HOOK);
  await form.getByRole("button", { name: "Add channel" }).click();
  // A private address is refused until the board allows it.
  await expect(form.getByRole("alert")).toContainText("private");

  await section.getByLabel(/Allow private addresses/).check();
  await expect(section.getByLabel(/Allow private addresses/)).toBeChecked();
  await form.getByRole("button", { name: "Add channel" }).click();

  const reveal = section.getByRole("region", { name: "New signing secret" });
  const first = await reveal.getByLabel("Signing secret").inputValue();
  expect(first).toMatch(/^ashsig_/);
  await reveal.getByRole("button", { name: "Done" }).click();
  await expect(reveal).toBeHidden();
  await expect(page.getByText(first)).toHaveCount(0);

  const item = section.getByRole("listitem", { name: "Home hook" });
  await expect(item).toContainText("Generic webhook");
  await expect(item).toContainText("********");
  expect((await channels())[0]?.secret).toBe("********");

  await item.getByRole("button", { name: "Send test" }).click();
  await expect(item.getByRole("status")).toContainText("Test message failed");
  const attempts = item.getByRole("table", { name: "Recent attempts for Home hook" });
  await expect(attempts.getByRole("row", { name: /Test message/ })).toContainText("Failed");

  await item.getByRole("button", { name: "Edit" }).click();
  const edit = section.getByRole("form", { name: "Edit Home hook" });
  await edit.getByLabel("Name").fill("Loud hook");
  await edit.getByLabel("Run dead").uncheck();
  await edit.getByRole("button", { name: "Save" }).click();
  const renamed = section.getByRole("listitem", { name: "Loud hook" });
  await expect(renamed).toContainText("New questions, Run stale");
  expect((await channels())[0]).toMatchObject({
    name: "Loud hook",
    events: ["question_asked", "run_stale"],
  });

  await renamed.getByRole("button", { name: "Rotate signing secret" }).click();
  const second = await reveal.getByLabel("Signing secret").inputValue();
  expect(second).toMatch(/^ashsig_/);
  expect(second).not.toBe(first);
  await reveal.getByRole("button", { name: "Done" }).click();

  await renamed.getByRole("button", { name: "Remove..." }).click();
  await renamed.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(section.getByText("No channels on this board yet.")).toBeVisible();
  expect(await channels()).toEqual([]);
});

test("adds a Telegram chat, which asks for a chat id and has no signing secret", async ({
  page,
  board,
}) => {
  await page.goto(`/settings?board=${board.key}`);
  const section = page.getByRole("region", { name: "Notification channels" });
  await section.getByRole("button", { name: "Add channel" }).click();
  const form = section.getByRole("form", { name: "New channel" });
  await expect(form.getByLabel("Chat id")).toHaveCount(0);
  await form.getByLabel("Kind").selectOption("telegram");
  await form.getByLabel("Name").fill("Phone");
  await form.getByLabel("Bot token").fill("12345678:ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  await form.getByLabel("Chat id").fill("@ashlog_alerts");
  await form.getByLabel("Run stale").uncheck();
  await form.getByRole("button", { name: "Add channel" }).click();

  const item = section.getByRole("listitem", { name: "Phone" });
  await expect(item).toContainText("Telegram chat");
  await expect(item).toContainText("New questions, Run dead · chat @ashlog_alerts");
  await expect(section.getByRole("region", { name: "New signing secret" })).toHaveCount(0);
});
