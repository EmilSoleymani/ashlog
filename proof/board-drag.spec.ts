// Drag and drop on the Board view (#147): a card carried into another epic's
// row and column, the drop with its Undo toast, an agent-held card's claim
// warning, keyboard dragging, and a refused drop snapping back, in light and dark.
import type { Page } from "@playwright/test";
import { carry, drag, settled } from "../e2e/board-drag.ts";
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test.use({ viewport: { width: 1280, height: 1000 } });

/** Waits for the drop and the card's slide into its place to finish, for a clean shot. */
async function landed(page: Page) {
  await settled(page);
  await page.waitForTimeout(500);
}

test("Drag and drop between cells and rows", async ({ page, board, ashlog }, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const { key: camera } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "epic",
    title: "Isometric camera",
  });
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });

  await page.goto(`/b/${board.key}/board`);
  const epicLane = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  const cameraLane = page.getByRole("region", { name: `${camera} Isometric camera` });
  const noEpic = page.getByRole("region", { name: "No epic" });
  const toast = page.getByRole("status").filter({ hasText: /^Moved / });
  const inProgress = epicLane.getByRole("list", { name: /In progress$/ });
  await expect(inProgress.getByRole("listitem")).toHaveCount(1);
  await shot(page, testInfo, "01-board-light");

  await carry(page, loose, inProgress);
  await expect(page.locator("[data-dragging]").first()).toBeVisible();
  await shot(page, testInfo, "02-carrying-into-an-epic");
  await page.mouse.up();
  await expect(toast).toContainText(`Moved ${loose} to In progress in ${board.epic} Sign-in flow.`);
  await expect(noEpic.getByRole("listitem")).toHaveCount(0);
  await landed(page);
  await shot(page, testInfo, "03-dropped-with-undo");

  await drag(page, task, cameraLane.getByRole("list", { name: /In review$/ }), { follow: true });
  await expect(toast).toContainText(`Moved ${task} to In review in ${camera} Isometric camera.`);
  await expect(toast).toContainText("The move keeps its claim.");
  await landed(page);
  await shot(page, testInfo, "04-claim-warning");

  // By keyboard: Space picks the card up, arrows move it, Space drops it.
  await settled(page);
  await page.getByRole("button", { name: `Drag ${story}` }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("[data-dragging]").first()).toBeVisible();
  await shot(page, testInfo, "05-keyboard-drag");
  await page.keyboard.press("Space");
  await expect(toast).toContainText(`Moved ${story} to`);

  // The camera epic becomes a story under the loose card after the board loaded,
  // so the server refuses the drop and the card snaps back.
  await settled(page);
  const { key: rig } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "epic",
    title: "Camera rig",
  });
  await page.reload();
  const rigLane = page.getByRole("region", { name: `${rig} Camera rig` });
  await expect(rigLane).toBeVisible();
  await ashlog.api("PATCH", `/issues/${rig}`, { type: "story", parent: loose });
  await drag(page, loose, rigLane.getByRole("list").first(), { follow: true });
  await expect(page.getByRole("alert")).toContainText("it would be its own ancestor");
  await settled(page);
  await expect(rigLane).toHaveCount(0); // The refetch shows the rig as a story now.
  await expect(inProgress.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await landed(page);
  await shot(page, testInfo, "06-refused-snaps-back");

  await useDarkTheme(page);
  await settled(page);
  await carry(page, story, noEpic.getByRole("list").first(), { follow: true });
  await expect(page.locator("[data-dragging]").first()).toBeVisible();
  await shot(page, testInfo, "07-carrying-dark");
  await page.mouse.up();
  await expect(toast).toContainText("No epic.");
  await landed(page);
  await shot(page, testInfo, "08-dropped-dark");
});
