import { expect, test } from "./fixtures.ts";

// Keyboard shortcuts and the shortcut help (#157), docs/ui/app-shell.md decision 6.

test("shortcuts move between pages and open the shell's dialogs", async ({
  page,
  board,
  ashlog,
}) => {
  const { boards } = await ashlog.api<{ boards: { key: string }[] }>("GET", "/boards");
  await page.goto(`/b/${board.key}/list`);
  await expect(page.getByRole("link", { name: "Sign-in flow" }).first()).toBeVisible();

  const go = async (second: string) => {
    await page.keyboard.press("g");
    await page.keyboard.press(second);
  };
  await go("b");
  await expect(page).toHaveURL(`/b/${board.key}/board`);
  await go("e");
  await expect(page).toHaveURL(`/b/${board.key}/epics`);
  await go("q");
  await expect(page).toHaveURL("/questions");
  await go("r");
  await expect(page).toHaveURL("/roster");
  // A cross-board page keeps the last board, so G L goes back to its list.
  await go("l");
  await expect(page).toHaveURL(`/b/${board.key}/list`);

  await page.keyboard.press("1");
  await expect(page).toHaveURL(`/b/${boards[0]?.key}/list`);
  await page.goto(`/b/${board.key}/list`);
  await expect(page.getByRole("link", { name: "Sign-in flow" }).first()).toBeVisible();

  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  await page.keyboard.press("[");
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  // S from the rail opens the sidebar with the board menu.
  await page.keyboard.press("s");
  await expect(sidebar).toHaveAttribute("data-collapsed", "false");
  await expect(page.getByRole("menu", { name: "Boards" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Boards" })).toBeHidden();

  const html = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("t");
  await expect(html).toHaveClass(/dark/);

  await page.keyboard.press("c");
  const create = page.getByRole("dialog", { name: "New issue" });
  await expect(create).toBeVisible();
  // Typing in the dialog does not fire shortcuts.
  await create.getByLabel("Title").pressSequentially("tg1");
  await expect(create.getByLabel("Title")).toHaveValue("tg1");
  await expect(html).toHaveClass(/dark/);
  await page.keyboard.press("Escape");
  await expect(create).toBeHidden();

  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  await expect(help.getByRole("definition")).toHaveText([
    "New issue",
    "Open the board switcher",
    "Jump to board 1 to 9",
    "Go to List",
    "Go to Board",
    "Go to Epics",
    "Go to Questions",
    "Go to Roster",
    "Collapse or expand the sidebar",
    "Toggle the theme",
    "Show keyboard shortcuts",
    "Close any dialog or menu",
  ]);
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await expect(help).toBeVisible();
});

test("shortcuts stay quiet while typing, and G times out", async ({ page, board }) => {
  await page.goto(`/b/${board.key}/list`);
  await expect(page.getByRole("link", { name: "Sign-in flow" }).first()).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search issues" });
  await search.pressSequentially("gb[t");
  await expect(search).toHaveValue("gb[t");
  await expect(page).toHaveURL(new RegExp(`/b/${board.key}/list`));
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toHaveAttribute(
    "data-collapsed",
    "false",
  );

  await search.blur();
  await page.keyboard.press("g");
  await page.waitForTimeout(1300);
  await page.keyboard.press("b");
  await expect(page).toHaveURL(`/b/${board.key}/list`);
});

test("a shortcut pressed right after a dialog closes works", async ({ page, board }) => {
  await page.goto(`/b/${board.key}/list`);
  await expect(page.getByRole("link", { name: "Sign-in flow" }).first()).toBeVisible();
  await page.keyboard.press("c");
  const create = page.getByRole("dialog", { name: "New issue" });
  await create.getByLabel("Title").fill("Never mind");

  // Close it and press ? before the browser paints a frame: until then, a
  // closed dialog that is still mounted can keep the focus in its field.
  await create.getByRole("button", { name: "Cancel" }).evaluate(async (cancel) => {
    const { ownerDocument } = cancel;
    const { KeyboardEvent } = ownerDocument.defaultView;
    cancel.click();
    await Promise.resolve();
    ownerDocument.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true }),
    );
  });
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
});
