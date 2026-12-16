import { expect, startRun, test } from "./fixtures.ts";

// The Board view's Move to... menu (#146): each choice is one PATCH, the board
// updates in place, Undo puts the card back, an agent's claim gets a warning,
// refusals show the server's message, and the menu works by keyboard alone.

test("Move to... moves cards between epics, columns and places", async ({
  page,
  board,
  ashlog,
}) => {
  const [story, task, loose] = board.issues as [string, string, string];
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });
  const patches: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH") patches.push(r.url());
  });

  await page.goto(`/b/${board.key}/board`);
  const epicLane = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  const noEpic = page.getByRole("region", { name: "No epic" });
  const toast = page.getByRole("status").filter({ hasText: "Moved" });

  // Into an epic, then Undo.
  await page.getByRole("button", { name: `Move ${loose}` }).click();
  const menu = page.getByRole("menu", { name: `Move ${loose} to` });
  await menu.getByRole("menuitem", { name: `${board.epic} Sign-in flow` }).click();
  await expect(toast).toContainText(`Moved ${loose} to ${board.epic} Sign-in flow.`);
  await expect(epicLane.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await expect(noEpic.getByRole("listitem")).toHaveCount(0);
  expect(patches).toHaveLength(1);
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(noEpic.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await expect(toast).toHaveCount(0);
  expect(patches).toHaveLength(2);

  // By keyboard alone: open, arrow to a column, Enter; focus returns to the button.
  const trigger = page.getByRole("button", { name: `Move ${story}` });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu", { name: `Move ${story} to` })).toBeVisible();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "In progress" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toast).toContainText(`Moved ${story} to In progress.`);
  await expect(trigger).toBeFocused();
  const inProgress = epicLane.getByRole("list", { name: /In progress$/ });
  await expect(inProgress.getByRole("listitem").first()).toHaveAccessibleName(new RegExp(story));
  await trigger.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Bottom of the cell; the agent's card warns that its claim is kept.
  await page.getByRole("button", { name: `Move ${task}` }).click();
  await page.getByRole("menuitem", { name: "Top of cell" }).click();
  await expect(toast).toContainText(`Moved ${task} to the top of its cell.`);
  await expect(toast).toContainText(
    `night-loop (claude-code) holds ${task}. The move keeps its claim.`,
  );
  await expect(inProgress.getByRole("listitem").first()).toHaveAccessibleName(new RegExp(task));
  await page.getByRole("button", { name: `Move ${task}` }).click();
  await page.getByRole("menuitem", { name: "Bottom of cell" }).click();
  await expect(inProgress.getByRole("listitem").last()).toHaveAccessibleName(new RegExp(task));
});

test("Move to... shows the server's refusal", async ({ page, board, ashlog }) => {
  const loose = board.issues[2] as string;
  const { key: camera } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "epic",
    title: "Isometric camera",
  });
  await ashlog.api("POST", `/boards/${board.key}/issues`, {
    type: "task",
    title: "Snap vertices",
    parent: loose,
  });
  await page.goto(`/b/${board.key}/board`);
  await expect(page.getByRole("region", { name: `${camera} Isometric camera` })).toBeVisible();
  // The epic stops being one after the board loaded: a card with children cannot go under it.
  await ashlog.api("PATCH", `/issues/${camera}`, { type: "story" });

  await page.getByRole("button", { name: `Move ${loose}` }).click();
  await page.getByRole("menuitem", { name: `${camera} Isometric camera` }).click();
  await expect(page.getByRole("alert")).toContainText(
    `${loose} has children, so it cannot become a sub-issue of ${camera}.`,
  );
  await expect(
    page
      .getByRole("region", { name: "No epic" })
      .getByRole("listitem", { name: new RegExp(loose) }),
  ).toBeVisible();
});
