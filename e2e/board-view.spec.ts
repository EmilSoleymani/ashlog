import { expect, startRun, test } from "./fixtures.ts";

// The Board view (#145): epic swimlanes with counts, cards with badges and
// claims, collapse kept across reloads, and a card opening the issue modal.

test("the board shows epic rows, cards and the modal", async ({ page, board, ashlog }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  await ashlog.api("POST", `/boards/${board.key}/issues`, {
    type: "task",
    title: "Store the cookie",
    parent: story,
  });
  await ashlog.api("POST", `/issues/${story}/blocked-by`, { blocker: loose });
  await ashlog.api("POST", `/issues/${board.epic}/notes`, {
    kind: "update",
    body: "Going well.",
    health: "on_track",
  });
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });

  await page.goto(`/b/${board.key}/board`);
  const lane = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  await expect(lane.getByRole("heading")).toContainText("0/2 done");
  await expect(lane.getByRole("heading")).toContainText("1 blocked");
  await expect(lane.getByRole("heading")).toContainText("On track");

  const card = lane.getByRole("listitem", { name: `${story} Sign in with a token` });
  await expect(card).toContainText("0/1 sub");
  await expect(card).toContainText(`Blocked · ${loose}`);
  await expect(card).toContainText("Needs triage");
  const claimed = lane.getByRole("listitem", { name: `${task} Remember the session` });
  await expect(claimed).toContainText("night-loop (claude-code)");
  await expect(claimed).not.toContainText("Stale");
  // Sub-issues are not cards.
  await expect(page.getByRole("listitem", { name: /Store the cookie/ })).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "No epic" })
      .getByRole("listitem", { name: new RegExp(loose) }),
  ).toBeVisible();

  // Collapse keeps per-column counts and survives a reload.
  await page.getByRole("button", { name: `Collapse ${board.epic} Sign-in flow` }).click();
  await expect(lane.getByRole("listitem")).toHaveCount(0);
  await expect(lane).toContainText("In progress: 1");
  await page.reload();
  await expect(
    page.getByRole("button", { name: `Expand ${board.epic} Sign-in flow` }),
  ).toBeVisible();
  await expect(lane.getByRole("listitem")).toHaveCount(0);
  await page.getByRole("button", { name: `Expand ${board.epic} Sign-in flow` }).click();

  // A card opens the shared issue modal; Esc closes it.
  await card.getByRole("link").click();
  const modal = page.getByRole("dialog");
  await expect(modal).toHaveAccessibleName(`Issue ${story}`);
  await expect(page).toHaveURL(new RegExp(`/board\\?issue=${story}`));
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
});
