import { expect, test } from "./fixtures.ts";

// The placeholder home page and the harness itself. UI tickets replace the
// home page test with their own main flow.

test("the home page shows the server answering", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Ashlog" })).toBeVisible();
  await expect(page.getByTestId("server-status")).toHaveText(/^Server ok, version /);
});

test("the page is signed in and the board is seeded", async ({ page, board }) => {
  const res = await page.request.get(`/boards/${board.key}/issues`);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { issues: { key: string }[] };
  expect(body.issues.map((i) => i.key).sort()).toEqual([board.epic, ...board.issues].sort());
});

test("each test gets its own board", async ({ board, ashlog }) => {
  const { boards } = await ashlog.api<{ boards: { key: string }[] }>("GET", "/boards");
  expect(boards.map((b) => b.key)).toContain(board.key);
});

test("a context that did not sign in is refused by the API", async ({ browser, baseURL }) => {
  const anonymous = await browser.newContext();
  const res = await anonymous.request.get(`${baseURL}/boards`);
  expect(res.status()).toBe(401);
  await anonymous.close();
});
