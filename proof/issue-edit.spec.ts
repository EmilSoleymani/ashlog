// Editing from the issue view (#143): the title and description editors, the
// field pickers, a refusal next to its field, a version conflict that keeps
// the person's text, and archive / restore from the actions menu, in light
// and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("edit an issue in the panel and the modal, in light and dark", async ({
  page,
  board,
  ashlog,
}, testInfo) => {
  const [story, , loose] = board.issues as [string, string, string];
  await ashlog.api("POST", `/boards/${board.key}/labels`, { name: "ui" });
  await ashlog.api("POST", `/boards/${board.key}/labels`, { name: "auth" });
  await ashlog.api("PATCH", `/issues/${story}`, {
    description: "Trade a token for a **browser session**.",
    addLabels: ["auth"],
  });

  await page.goto(`/b/${board.key}/list?issue=${story}`);
  const panel = page.getByRole("complementary", { name: `Issue ${story}` });
  await expect(panel.getByLabel("Status")).toHaveValue(/\d+/);
  await shot(page, testInfo, "01-panel-fields-light");

  await panel.getByRole("button", { name: "Sign in with a token" }).click();
  await panel.getByRole("textbox", { name: "Title" }).fill("Sign in with an API token");
  await shot(page, testInfo, "02-title-editing");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Sign in with an API token" })).toBeVisible();

  await panel.getByLabel("Status").selectOption({ label: "In progress" });
  await panel.getByLabel("Readiness").selectOption({ label: "Ready for agent" });
  await panel.getByLabel("Model tier").selectOption("light");
  await panel.getByLabel("Add label").selectOption("ui");
  await expect(panel.getByRole("button", { name: "Remove label ui" })).toBeVisible();
  await shot(page, testInfo, "03-fields-saved");

  await panel.getByLabel("Type").selectOption("epic");
  await expect(panel.getByRole("alert")).toBeVisible();
  await shot(page, testInfo, "04-refused-next-to-field");

  await panel.getByRole("button", { name: "Edit description" }).click();
  const editor = panel.getByRole("textbox", { name: "Description" });
  await editor.fill("Trade a token for a **browser session**.\n\n- Paste it\n- Press Sign in");
  await shot(page, testInfo, "05-description-editor");
  await ashlog.api("PATCH", `/issues/${story}`, { description: "Someone else wrote _this_." });
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("region", { name: "Newer description" })).toBeVisible();
  await shot(page, testInfo, "06-conflict-keeps-your-text");

  await panel.getByRole("button", { name: "Save over the newer version" }).click();
  await expect(editor).toHaveCount(0);
  await expect(panel.getByText("Press Sign in")).toBeVisible();
  await shot(page, testInfo, "07-description-saved");

  await useDarkTheme(page);
  await page.goto(`/b/${board.key}/list?issue=${loose}&modal=true`);
  await expect(page.locator("html")).toHaveClass(/dark/);
  const modal = page.getByRole("dialog", { name: `Issue ${loose}` });
  await modal.getByRole("button", { name: "Issue actions" }).click();
  await expect(modal.getByRole("menuitem", { name: "Archive" })).toBeVisible();
  await shot(page, testInfo, "08-modal-menu-dark");

  await modal.getByRole("menuitem", { name: "Archive" }).click();
  await expect(modal.getByRole("status")).toContainText("Archived");
  await shot(page, testInfo, "09-archived-dark");

  await modal.getByRole("button", { name: "Issue actions" }).click();
  await modal.getByRole("menuitem", { name: "Restore" }).click();
  await expect(modal.getByRole("status")).toHaveCount(0);
  await modal.getByRole("button", { name: "Add a description" }).click();
  await modal.getByRole("textbox", { name: "Description" }).fill("Shrink the footer below 640px.");
  await shot(page, testInfo, "10-restored-editing-dark");
});
