// The List view (#140): issues grouped by epic with the Blocked tag, claims and
// sub-issue parents, then search by title and by key, in light and dark.
import { expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("issue list grouped by epic, in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const create = (body: object) =>
    ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, body).then((i) => i.key);
  await create({ type: "task", title: "Store the cookie", parent: story });
  const billing = await create({ type: "epic", title: "Billing" });
  await create({ type: "spike", title: "Compare payment providers", parent: billing });
  await create({ type: "epic", title: "Onboarding (empty)" });
  await ashlog.api("POST", `/issues/${task}/blocked-by`, { blocker: loose });
  await ashlog.api("POST", `/issues/${story}/claim`);

  await page.goto(`/b/${board.key}/list`);
  const list = page.getByRole("main");
  await expect(page.getByRole("region", { name: "No epic" })).toBeVisible();
  await expect(page.getByText(`Blocked by ${loose}`)).toBeVisible();
  await shot(page, testInfo, "01-list-light");

  const search = page.getByRole("searchbox", { name: "Search issues" });
  await search.fill("cookie");
  await expect(list.getByRole("listitem")).toHaveText([/Store the cookie/]);
  await shot(page, testInfo, "02-search-title");

  await search.fill(loose);
  await expect(list.getByRole("listitem")).toHaveText([/Footer overlaps/]);
  await shot(page, testInfo, "03-search-key");

  await search.fill(board.epic);
  await expect(list.getByRole("region")).toHaveCount(1);
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await shot(page, testInfo, "04-search-epic");

  await search.fill("nothing like this");
  await expect(page.getByText('No issues match "nothing like this".')).toBeVisible();
  await shot(page, testInfo, "05-no-match");

  await search.fill("");
  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("region", { name: "No epic" })).toBeVisible();
  await shot(page, testInfo, "06-list-dark");

  const empty = `${board.key}Z`;
  await ashlog.api("POST", "/boards", { key: empty, name: "Empty board" });
  await page.goto(`/b/${empty}/list`);
  await expect(page.getByText("No issues on this board yet.")).toBeVisible();
  await shot(page, testInfo, "07-empty-board-dark");
});
