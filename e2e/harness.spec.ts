import { expect, test } from "./fixtures.ts";

// The harness itself. Each UI feature has its own spec file next to this one.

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

test("the worker has a fake GitHub to seed", async ({ github }) => {
  github.addRepo("acme/app");
  github.addPull("acme/app", { number: 1, title: "ASH-1 First" });
  const res = await fetch(`${github.url}/repos/acme/app/pulls`);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { number: number }[]).map((p) => p.number)).toEqual([1]);
});
