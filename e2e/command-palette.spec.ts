import { expect, test } from "./fixtures.ts";

// The command palette (#158): ⌘K / Ctrl K or the sidebar's Search, then
// actions, pages, boards and issues, all by keyboard.

test("a typed key puts its issue first and Enter opens it", async ({ page, board }) => {
  const key = board.issues[1] as string;
  await page.goto(`/b/${board.key}/list`);
  await expect(
    page
      .getByRole("navigation", { name: "Board views" })
      .getByRole("link", { name: "Sign-in flow" }),
  ).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page
    .getByRole("combobox", { name: /^Search commands/ })
    .pressSequentially(key.toLowerCase());
  const first = palette.getByRole("option").first();
  await expect(first).toContainText(key);
  await expect(first).toContainText("Remember the session");
  await expect(first).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(`/b/${board.key}/list?issue=${key}`);
  await expect(page.getByRole("complementary", { name: `Issue ${key}` })).toBeVisible();
});

test("typing is debounced, and words find issues by title", async ({ page, board, ashlog }) => {
  // Search spans every board in the worker's database, so the title needs a
  // word no other test's issue has.
  const word = `quartz${board.key.toLowerCase()}`;
  const { key } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "task",
    title: `Polish the ${word} lantern`,
  });
  await page.goto(`/b/${board.key}/list`);
  const searches: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/search/issues")) searches.push(request.url());
  });
  await page.getByRole("button", { name: "Search" }).click();
  await page
    .getByRole("combobox", { name: /^Search commands/ })
    .pressSequentially(`${word} lantern`, { delay: 20 });
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette.getByRole("group", { name: "Issues" })).toContainText(key);
  expect(searches.length).toBeLessThanOrEqual(2);
});

test("arrow keys move and wrap, Enter runs an action, Esc closes", async ({ page, board }) => {
  await page.goto(`/b/${board.key}/list`);
  await expect(
    page
      .getByRole("navigation", { name: "Board views" })
      .getByRole("link", { name: "Sign-in flow" }),
  ).toBeVisible();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const selected = palette.getByRole("option", { selected: true });

  await page.keyboard.press("ControlOrMeta+k");
  await expect(selected).toHaveText("New issue");
  await page.keyboard.press("ArrowUp");
  await expect(selected).toHaveText(new RegExp(board.name));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(selected).toHaveText(/Switch to (dark|light) theme/);
  const dark = await page.locator("html").evaluate((el) => el.classList.contains("dark"));
  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.locator("html")).toHaveClass(dark ? /^(?!.*dark)/ : /dark/);

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: /^Search commands/ }).fill("roster");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/roster");

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: /^Search commands/ }).fill("new issue");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "New issue" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});
