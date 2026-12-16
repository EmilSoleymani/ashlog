import { expect, test } from "./fixtures.ts";

// Editing from the issue view (#143): every field, the title and the
// description save through PATCH /issues/{ref} with if_version.

test("every field of the issue view saves", async ({ page, board, ashlog }) => {
  const story = board.issues[0] as string;
  await ashlog.api("POST", `/boards/${board.key}/labels`, { name: "ui" });
  await page.goto(`/b/${board.key}/list?issue=${story}`);
  const panel = page.getByRole("complementary", { name: `Issue ${story}` });

  await panel.getByRole("button", { name: "Sign in with a token" }).click();
  await panel.getByRole("textbox", { name: "Title" }).fill("Sign in with an API token");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Sign in with an API token" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in with an API token" })).toBeVisible();

  await panel.getByLabel("Status").selectOption({ label: "In progress" });
  await panel.getByLabel("Readiness").selectOption({ label: "Ready for agent" });
  await panel.getByLabel("Model tier").selectOption("light");
  await panel.getByLabel("Add label").selectOption("ui");
  await expect(panel.getByRole("button", { name: "Remove label ui" })).toBeVisible();

  await panel.getByRole("button", { name: "Add a description" }).click();
  await panel.getByRole("textbox", { name: "Description" }).fill("Paste the **token**.");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("region", { name: "Description" }).locator("strong")).toHaveText(
    "token",
  );

  const saved = await ashlog.api<Record<string, unknown>>("GET", `/issues/${story}`);
  expect(saved).toMatchObject({
    title: "Sign in with an API token",
    status: "In progress",
    readiness: "ready_for_agent",
    modelTier: "light",
    modelTierSource: "set",
    labels: ["ui"],
    description: "Paste the **token**.",
  });

  await panel.getByRole("button", { name: "Remove label ui" }).click();
  await expect(panel.getByRole("button", { name: "Remove label ui" })).toHaveCount(0);

  // A refused change shows the server's error next to its field and keeps the old value.
  await panel.getByLabel("Type").selectOption("epic");
  await expect(panel.getByRole("alert")).toContainText("parent");
  await expect(panel.getByLabel("Type")).toHaveValue("story");
});

test("Esc in an editor cancels the edit and keeps the modal open", async ({ page, board }) => {
  const story = board.issues[0] as string;
  await page.goto(`/b/${board.key}/list?issue=${story}&modal=true`);
  const modal = page.getByRole("dialog", { name: `Issue ${story}` });
  await modal.getByRole("button", { name: "Sign in with a token" }).click();
  await modal.getByRole("textbox", { name: "Title" }).fill("Not this");
  await page.keyboard.press("Escape");
  await expect(modal.getByRole("heading", { name: "Sign in with a token" })).toBeVisible();
  await modal.getByRole("button", { name: "Add a description" }).click();
  await page.keyboard.press("j");
  await page.keyboard.press("Escape");
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("textbox", { name: "Description" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
});

test("a conflicting edit keeps the person's text and shows the newer one", async ({
  page,
  board,
  ashlog,
}) => {
  const loose = board.issues[2] as string;
  await page.goto(`/b/${board.key}/list?issue=${loose}`);
  const panel = page.getByRole("complementary", { name: `Issue ${loose}` });
  await panel.getByRole("button", { name: "Add a description" }).click();
  const editor = panel.getByRole("textbox", { name: "Description" });
  await editor.fill("Mine: shrink the footer.");

  await ashlog.api("PATCH", `/issues/${loose}`, { description: "Theirs: hide the footer." });
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("Someone changed this issue");
  await expect(panel.getByRole("region", { name: "Newer description" })).toContainText(
    "Theirs: hide the footer.",
  );
  await expect(editor).toHaveValue("Mine: shrink the footer.");
  const theirs = await ashlog.api<{ description: string }>("GET", `/issues/${loose}`);
  expect(theirs.description).toBe("Theirs: hide the footer.");

  await panel.getByRole("button", { name: "Save over the newer version" }).click();
  await expect(editor).toHaveCount(0);
  await expect(panel.getByRole("region", { name: "Description", exact: true })).toContainText(
    "Mine: shrink the footer.",
  );
});

test("archive hides the issue from the list and restore brings it back", async ({
  page,
  board,
}) => {
  const loose = board.issues[2] as string;
  await page.goto(`/b/${board.key}/list?issue=${loose}`);
  const panel = page.getByRole("complementary", { name: `Issue ${loose}` });
  const row = page.getByRole("link", { name: "Footer overlaps on small screens" });
  await expect(row).toBeVisible();

  await panel.getByRole("button", { name: "Issue actions" }).click();
  await panel.getByRole("menuitem", { name: "Archive" }).click();
  await expect(panel.getByRole("status")).toContainText("Archived");
  await expect(row).toHaveCount(0);

  await panel.getByRole("button", { name: "Issue actions" }).click();
  await panel.getByRole("menuitem", { name: "Restore" }).click();
  await expect(panel.getByRole("status")).toHaveCount(0);
  await expect(row).toBeVisible();
});
