// The Board view's Move to... menu (#146): the menu on a card, a move into
// another epic with its Undo toast, an agent-held card's claim warning, and a
// refusal from the server, in light and dark.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("Move to... menu, Undo, claim warning and refusal", async ({
  page,
  board,
  ashlog,
}, testInfo) => {
  const [, task, loose] = board.issues as [string, string, string];
  const { key: camera } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "epic",
    title: "Isometric camera",
  });
  const { key: shader } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "story",
    title: "Dither shader",
  });
  await ashlog.api("POST", `/boards/${board.key}/issues`, {
    type: "task",
    title: "Pick the dither pattern",
    parent: shader,
  });
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });

  await page.goto(`/b/${board.key}/board`);
  const noEpic = page.getByRole("region", { name: "No epic" });
  const cameraLane = page.getByRole("region", { name: `${camera} Isometric camera` });
  await expect(cameraLane).toBeVisible();

  await page.getByRole("button", { name: `Move ${loose}` }).click();
  await expect(page.getByRole("menu", { name: `Move ${loose} to` })).toBeVisible();
  await shot(page, testInfo, "01-menu-light");

  await page.getByRole("menuitem", { name: `${camera} Isometric camera` }).click();
  await expect(cameraLane.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Moved" })).toBeVisible();
  await shot(page, testInfo, "02-moved-with-undo");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(noEpic.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await shot(page, testInfo, "03-after-undo");

  await page.getByRole("button", { name: `Move ${task}` }).click();
  await page.getByRole("menuitem", { name: "Done" }).click();
  await expect(page.getByRole("status")).toContainText("The move keeps its claim.");
  await shot(page, testInfo, "04-claim-warning");

  // The epic stops being one after the board loaded, so the server refuses the move.
  await ashlog.api("PATCH", `/issues/${camera}`, { type: "story" });
  await page.getByRole("button", { name: `Move ${shader}` }).click();
  await page.getByRole("menuitem", { name: `${camera} Isometric camera` }).click();
  await expect(page.getByRole("alert")).toContainText("has children");
  await shot(page, testInfo, "05-refusal");

  await useDarkTheme(page);
  await page.getByRole("button", { name: `Move ${loose}` }).click();
  await expect(page.getByRole("menu", { name: `Move ${loose} to` })).toBeVisible();
  await shot(page, testInfo, "06-menu-dark");
});
