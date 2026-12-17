// The epic page's Updates tab (#150): the Update editor with its word meter in
// each tone, posted Updates newest first with health, author, date and related
// issues, and the sidebar's latest Update, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("epic updates in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, task] = board.issues as [string, string, string];
  await ashlog.api("POST", `/issues/${board.epic}/notes`, {
    kind: "update",
    health: "on_track",
    body: `Kicked off. **${task}** is first.`,
    relatedIssues: [task],
  });

  await page.goto(`/b/${board.key}/epics/${board.epic}`);
  const latest = page.getByRole("region", { name: "Latest update" });
  await expect(latest).toContainText("On track");
  await shot(page, testInfo, "01-sidebar-latest-update");

  await latest.getByRole("link", { name: "All updates" }).click();
  const form = page.getByRole("form", { name: "New update" });
  const post = form.getByRole("button", { name: "Post update" });
  const body = form.getByRole("textbox", { name: "Update" });
  await expect(page.getByRole("list", { name: "Updates" }).getByRole("article")).toHaveCount(1);
  await expect(post).toBeDisabled();
  await shot(page, testInfo, "02-updates-tab");

  await body.fill(
    `The token form shipped. ${story} slipped a day:\n\n- review found a bug\n- fix is in`,
  );
  await expect(post).toBeDisabled();
  await shot(page, testInfo, "03-no-health-yet");

  await form.getByRole("radio", { name: "At risk" }).check();
  await expect(post).toBeEnabled();
  await expect(form.locator("[data-tone]")).toHaveAttribute("data-tone", "ok");
  await shot(page, testInfo, "04-ready-green-meter");

  await body.fill("word ".repeat(230));
  await expect(form.locator("[data-tone]")).toHaveAttribute("data-tone", "near");
  await shot(page, testInfo, "05-amber-meter");

  await body.fill("word ".repeat(262));
  await expect(form).toContainText("12 over");
  await expect(post).toBeDisabled();
  await shot(page, testInfo, "06-red-meter-over");

  await body.fill(
    `The token form shipped. ${story} slipped a day:\n\n- review found a bug\n- fix is in`,
  );
  await post.click();
  await expect(page.getByRole("list", { name: "Updates" }).getByRole("article")).toHaveCount(2);
  await expect(latest).toContainText("At risk");
  await shot(page, testInfo, "07-posted-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "08-posted-dark");

  await body.fill("word ".repeat(240));
  await expect(form.locator("[data-tone]")).toHaveAttribute("data-tone", "near");
  await shot(page, testInfo, "09-amber-meter-dark");
});
