// The issue view (#141): the side panel from a list row, the modal from its
// expand control, j / k in the modal, a deep link, and an archived issue, in
// light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

const DESCRIPTION = [
  "Signing in trades a token for a **browser session**.",
  "",
  "## Steps",
  "",
  "1. Paste the token",
  "2. Press `Sign in`",
  "",
  '> Raw HTML is never rendered: <b onclick="alert(1)">this</b> shows as plain text.',
].join("\n");

test("issue view in the panel and the modal, in light and dark", async ({
  page,
  board,
  ashlog,
}, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  // Sub-issues sit in Todo beside their parent (a create without a column lands in Backlog).
  const create = (body: object) =>
    ashlog
      .api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
        ...body,
        columnId: board.todo,
      })
      .then((i) => i.key);
  await create({ type: "task", title: "Store the cookie", parent: story });
  await create({ type: "bug", title: "Token field loses focus", parent: story });
  await ashlog.api("PATCH", `/issues/${story}`, { description: DESCRIPTION });
  await ashlog.api("POST", `/issues/${story}/blocked-by`, { blocker: loose });
  await ashlog.api("POST", `/issues/${task}/blocked-by`, { blocker: story });
  await ashlog.api("POST", `/issues/${story}/claim`);
  await ashlog.api("POST", `/issues/${story}/comments`, {
    body: "Started on this. The cookie part is a **sub-issue**.",
  });

  await page.goto(`/b/${board.key}/list`);
  await page.getByRole("link", { name: "Sign in with a token" }).click();
  const panel = page.getByRole("complementary", { name: `Issue ${story}` });
  await expect(panel.getByRole("heading", { name: "Steps" })).toBeVisible();
  await shot(page, testInfo, "01-panel-light");

  await panel.getByRole("tab", { name: "History" }).click();
  await expect(panel.getByRole("tabpanel", { name: "History" })).toContainText("claimed it");
  await shot(page, testInfo, "02-panel-history");

  await panel.getByRole("link", { name: "Open in modal" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toHaveAccessibleName(`Issue ${story}`);
  await expect(modal.getByRole("region", { name: "Links" })).toContainText(loose);
  await shot(page, testInfo, "03-modal-light");

  await page.keyboard.press("j");
  await expect(modal).toHaveAccessibleName(`Issue ${task}`);
  await shot(page, testInfo, "04-modal-j-next");

  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await expect(modal).toHaveAccessibleName(`Issue ${board.epic}`);
  await expect(modal.getByRole("region", { name: "Issues in this epic" })).toBeVisible();
  await shot(page, testInfo, "05-modal-epic");

  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);

  await useDarkTheme(page);
  await page.goto(`/b/${board.key}/list?issue=${story}&modal=true`);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("dialog", { name: `Issue ${story}` })).toBeVisible();
  await shot(page, testInfo, "06-modal-deep-link-dark");

  await page.goto(`/b/${board.key}/list?issue=${story}`);
  await expect(panel.getByRole("heading", { name: "Sign in with a token" })).toBeVisible();
  await shot(page, testInfo, "07-panel-dark");

  await ashlog.api("POST", `/issues/${loose}/archive`);
  await page.goto(`/b/${board.key}/list?issue=${loose}`);
  const archived = page.getByRole("complementary", { name: `Issue ${loose}` });
  await expect(archived.getByRole("status")).toContainText("Archived");
  await shot(page, testInfo, "08-archived-dark");
});
