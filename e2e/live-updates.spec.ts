import type { Page } from "@playwright/test";
import { expect, startRun, test } from "./fixtures.ts";

// Live updates (#159): changes made through the API by someone else show up in
// the open list, board and roster without a reload, also after a server restart.

/** Resolves once the page's live update stream for the board is open. */
const streamOpen = (page: Page, key: string) =>
  page.waitForResponse((res) => res.url().endsWith(`/boards/${key}/events`) && res.ok());

/** Within a second or two, as the ticket asks; no reloads anywhere below. */
const LIVE = { timeout: 3_000 };

test("changes from another session show up live", async ({ page, board, ashlog }) => {
  const [story, , loose] = board.issues as [string, string, string];
  const opened = streamOpen(page, board.key);
  await page.goto(`/b/${board.key}/list`);
  await opened;
  await expect(page.getByText("Sign in with a token")).toBeVisible();

  await ashlog.api("PATCH", `/issues/${story}`, { title: "Sign in with a pasted token" });
  await expect(page.getByText("Sign in with a pasted token")).toBeVisible(LIVE);
  await ashlog.api("POST", `/boards/${board.key}/issues`, { type: "bug", title: "Typed live" });
  await expect(page.getByText("Typed live")).toBeVisible(LIVE);

  // The app keeps the stream across pages: the board view updates as well.
  await page.getByRole("link", { name: "Board", exact: true }).click();
  const lane = page.getByRole("region", { name: "No epic" });
  await expect(lane.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await ashlog.api("PATCH", `/issues/${loose}`, { title: "Footer fixed live" });
  await expect(lane.getByRole("listitem", { name: /Footer fixed live/ })).toBeVisible(LIVE);

  // A run starting elsewhere reaches the sidebar's working count.
  const roster = page.getByRole("navigation", { name: "All boards" }).getByRole("link", {
    name: "Roster",
  });
  const before = Number((await roster.textContent())?.replace(/\D/g, "") || 0);
  await ashlog.api("PATCH", `/issues/${story}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, `live-${board.key.toLowerCase()}`, { claim: board.key });
  await expect(roster).toContainText(String(before + 1), LIVE);
});

test("updates resume after the server restarts", async ({ page, board, ashlog }) => {
  const [story] = board.issues as [string];
  const opened = streamOpen(page, board.key);
  await page.goto(`/b/${board.key}/list`);
  await opened;
  await expect(page.getByText("Sign in with a token")).toBeVisible();

  const reopened = streamOpen(page, board.key);
  await ashlog.restart();
  await reopened;
  await ashlog.api("PATCH", `/issues/${story}`, { title: "Changed after the restart" });
  await expect(page.getByText("Changed after the restart")).toBeVisible(LIVE);
});
