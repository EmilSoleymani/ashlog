// The sample proof spec: copy this pattern for every UI ticket. Walk the
// feature's main flow, take a named shot at each state a reviewer should see,
// and check each state with an expect so a broken page fails the proof run.
// CI runs a proof spec only when the PR adds or edits it (scripts/ui-proof.ts).
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("home page in light and dark", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByTestId("server-status")).toHaveText(/^Server ok/);
  await shot(page, testInfo, "01-home-light");

  await useDarkTheme(page);
  await shot(page, testInfo, "02-home-dark");
});
