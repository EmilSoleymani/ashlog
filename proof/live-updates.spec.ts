// Live updates (#159): an issue changed through the API by another session
// shows up in the open list and board without a reload, in light and dark.
import type { Page } from "@playwright/test";
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const streamOpen = (page: Page, key: string) =>
  page.waitForResponse((res) => res.url().endsWith(`/boards/${key}/events`) && res.ok());
const LIVE = { timeout: 3_000 };

test("live updates in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, , loose] = board.issues as [string, string, string];
  const opened = streamOpen(page, board.key);
  await page.goto(`/b/${board.key}/list`);
  await opened;
  await expect(page.getByText("Sign in with a token")).toBeVisible();
  await shot(page, testInfo, "01-list-before-light");

  await ashlog.api("PATCH", `/issues/${story}`, { title: "Sign in with a pasted token" });
  await ashlog.api("POST", `/boards/${board.key}/issues`, {
    type: "bug",
    title: "Filed by another session",
  });
  await expect(page.getByText("Sign in with a pasted token")).toBeVisible(LIVE);
  await expect(page.getByText("Filed by another session")).toBeVisible(LIVE);
  await shot(page, testInfo, "02-list-after-light");

  await useDarkTheme(page);
  await page.getByRole("link", { name: "Board", exact: true }).click();
  const lane = page.getByRole("region", { name: "No epic" });
  await expect(lane.getByRole("listitem", { name: new RegExp(loose) })).toBeVisible();
  await shot(page, testInfo, "03-board-before-dark");

  await ashlog.api("PATCH", `/issues/${loose}`, { title: "Footer fixed in another session" });
  await expect(lane.getByRole("listitem", { name: /Footer fixed in another session/ })).toBeVisible(
    LIVE,
  );
  await shot(page, testInfo, "04-board-after-dark");
});
