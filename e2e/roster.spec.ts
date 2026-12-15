import { expect, startRun, test } from "./fixtures.ts";

// The Roster page (#152): one entry per agent run, its state, the issue it
// holds, and the sidebar's working count.

test("the roster lists each run with its state and held issue", async ({ page, board, ashlog }) => {
  // Agents are shared by the worker's server, so names carry the board key.
  const agent = `builder-${board.key.toLowerCase()}`;
  const [held] = board.issues;
  await ashlog.api("PATCH", `/issues/${held}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, agent, { model: "claude-sonnet-5-5", claim: board.key });
  await startRun(ashlog, agent);

  await page.goto("/roster");
  await expect(page.getByRole("heading", { name: "Roster" })).toBeVisible();
  const rows = page.getByRole("row").filter({ hasText: agent });
  // Several live runs of one agent: one entry each.
  await expect(rows).toHaveCount(2);

  const working = rows.filter({ hasText: "Working" });
  await expect(working).toContainText("claude-sonnet-5-5");
  await expect(working).toContainText("claude-code");
  await expect(working).toContainText(/just now|ago/);
  await expect(working.getByRole("link", { name: "Session" })).toHaveAttribute(
    "href",
    `https://example.com/sessions/${agent}`,
  );
  await expect(rows.filter({ hasText: "Idle" })).toHaveCount(1);

  // The sidebar's working count is the page's.
  const workingCount = await page.getByRole("row").filter({ hasText: "Working" }).count();
  const sidebar = page.getByRole("navigation", { name: "All boards" });
  await expect(sidebar.getByRole("link", { name: "Roster" })).toContainText(String(workingCount));
  await expect(page.getByText(`${workingCount} working`)).toBeVisible();

  // The held issue opens the issue on its board.
  await working.getByRole("link", { name: new RegExp(held as string) }).click();
  await expect(page).toHaveURL(`/b/${board.key}/list?issue=${held}`);
});
