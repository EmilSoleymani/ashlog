import { expect, test } from "./fixtures.ts";

// Board settings (#154): new board with its key checked as it is typed, rename
// and archive, columns (add, rename, reorder, remove) and labels, with every
// server refusal shown next to its control.

type Column = { name: string; position: number };
type Board = { key: string; name: string; columns: Column[] };
type Label = { name: string; color: string; archivedAt: string | null };

test("creates a board from the switcher's New board and opens its List view", async ({
  page,
  board,
}) => {
  await page.goto(`/b/${board.key}/list`);
  await page.getByRole("button", { name: board.name }).click();
  await page.getByRole("menuitem", { name: "New board" }).click();

  const form = page.getByRole("region", { name: "New board" });
  const key = form.getByLabel("Key");
  await expect(key).toBeFocused();
  await key.fill("9x");
  await expect(key).toHaveAttribute("aria-invalid", "true");
  await expect(key).toHaveAccessibleDescription(/starts with a capital letter/);
  await expect(form.getByRole("button", { name: "Create board" })).toBeDisabled();

  // Typed in lower case, the key is shown and sent in capitals.
  await key.fill(`${board.key.toLowerCase()}n`);
  await expect(key).toHaveValue(`${board.key}N`);
  await form.getByLabel("Name").fill("Newsroom");
  await form.getByRole("button", { name: "Create board" }).click();

  await expect(page).toHaveURL(`/b/${board.key}N/list`);
  await page.getByRole("button", { name: "Newsroom" }).click();
  await expect(page.getByRole("menuitem", { name: /Newsroom/ })).toBeVisible();

  // A taken key is the server's refusal, shown under the form.
  await page.goto("/settings");
  await form.getByLabel("Key").fill(board.key);
  await form.getByLabel("Name").fill("Again");
  await form.getByRole("button", { name: "Create board" }).click();
  await expect(form.getByRole("alert")).toContainText("taken");
});

test("reorders, renames, adds and removes columns, with refusals in place", async ({
  page,
  board,
  ashlog,
}) => {
  await page.goto(`/settings?board=${board.key}`);
  const columns = page.getByRole("list", { name: "Columns" });
  const names = async () =>
    (await ashlog.api<Board>("GET", `/boards/${board.key}`)).columns
      .sort((a, b) => a.position - b.position)
      .map((c) => c.name);

  await columns.getByRole("button", { name: "Move Todo left" }).click();
  await expect(columns.getByRole("listitem").first()).toHaveAccessibleName("Todo");
  expect((await names()).slice(0, 2)).toEqual(["Todo", "Backlog"]);
  await page.reload();
  await expect(columns.getByRole("listitem").first()).toHaveAccessibleName("Todo");

  // Done is the board's only Done column.
  const done = columns.getByRole("listitem", { name: "Done" });
  await done.getByRole("button", { name: "Remove Done" }).click();
  await expect(done.getByRole("alert")).toContainText("only Done column");

  // A second Todo column lets the first go, but it still holds the seeded issues.
  const region = page.getByRole("region", { name: "Columns" });
  await region.getByLabel("New column").fill("Up next");
  await region.getByLabel("Status category").selectOption("todo");
  await region.getByRole("button", { name: "Add column" }).click();
  await expect(columns.getByRole("listitem", { name: "Up next" })).toBeVisible();
  const todo = columns.getByRole("listitem", { name: "Todo" });
  await todo.getByRole("button", { name: "Remove Todo" }).click();
  await expect(todo.getByRole("alert")).toContainText("still holds");

  await columns.getByRole("button", { name: "Remove In review" }).click();
  await expect(columns.getByRole("listitem", { name: "In review" })).toBeHidden();

  await columns.getByLabel("Name of Up next").fill("Ready");
  await columns
    .getByRole("listitem", { name: "Up next" })
    .getByRole("button", { name: "Rename" })
    .click();
  await expect(columns.getByRole("listitem", { name: "Ready" })).toBeVisible();
  expect(await names()).toEqual(["Todo", "Backlog", "In progress", "Done", "Canceled", "Ready"]);
});

test("adds, renames, recolours and archives labels", async ({ page, board, ashlog }) => {
  await page.goto(`/settings?board=${board.key}`);
  const region = page.getByRole("region", { name: "Labels" });
  const labels = region.getByRole("list", { name: "Labels" });
  await expect(region).toContainText("No labels on this board yet.");

  for (const [name, color] of [
    ["bug", "red"],
    ["ux", "teal"],
  ] as const) {
    await region.getByLabel("New label", { exact: true }).fill(name);
    await region.getByLabel("New label colour").selectOption({ label: color });
    await region.getByRole("button", { name: "Add label" }).click();
    await expect(labels.getByRole("listitem", { name })).toBeVisible();
  }

  const ux = labels.getByRole("listitem", { name: "ux" });
  await ux.getByLabel("Name of ux").fill("BUG");
  await ux.getByRole("button", { name: "Rename" }).click();
  await expect(ux.getByRole("alert")).toContainText("already has a label");

  await ux.getByLabel("Name of ux").fill("design");
  await ux.getByRole("button", { name: "Rename" }).click();
  const design = labels.getByRole("listitem", { name: "design" });
  await design.getByLabel("Colour of design").selectOption({ label: "violet" });
  await design.getByRole("button", { name: "Archive" }).click();
  await expect(design.getByRole("button", { name: "Restore" })).toBeVisible();

  const { labels: saved } = await ashlog.api<{ labels: Label[] }>(
    "GET",
    `/boards/${board.key}/labels`,
  );
  const colors = await ashlog.api<{ colors: { name: string; hex: string }[] }>(
    "GET",
    "/label-colors",
  );
  const violet = colors.colors.find((c) => c.name === "violet")?.hex;
  expect(saved.find((l) => l.name === "design")).toMatchObject({ color: violet });
  expect(saved.find((l) => l.name === "design")?.archivedAt).not.toBeNull();
});

test("renames and archives a board", async ({ page, board, ashlog }) => {
  await ashlog.api("POST", "/boards", { key: `${board.key}A`, name: "Archive me" });
  await page.goto(`/settings?board=${board.key}A`);
  const region = page.getByRole("region", { name: "Board", exact: true });
  await region.getByLabel("Board name").fill("Old ideas");
  await region.getByRole("button", { name: "Rename board" }).click();
  await expect(page.getByLabel("Board settings for")).toContainText(`${board.key}A · Old ideas`);

  await region.getByRole("button", { name: "Archive board" }).click();
  await region.getByRole("button", { name: "Confirm archive" }).click();
  await expect(page.getByLabel("Board settings for")).not.toHaveValue(`${board.key}A`);
  const { boards } = await ashlog.api<{ boards: Board[] }>("GET", "/boards");
  expect(boards.map((b) => b.key)).not.toContain(`${board.key}A`);
});
