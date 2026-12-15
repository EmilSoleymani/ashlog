// The Roster page (#152): one entry per agent run with its state badge, the
// issue it holds and for how long, and the sidebar's working count.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("roster in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [first, second] = board.issues;
  for (const issue of [first, second]) {
    await ashlog.api("PATCH", `/issues/${issue}`, { readiness: "ready_for_agent" });
  }
  await startRun(ashlog, "builder", { model: "claude-sonnet-5-5", claim: board.key });
  await startRun(ashlog, "builder", { model: "claude-sonnet-5-5" });
  await startRun(ashlog, "reviewer", { model: "claude-opus-5-5", claim: board.key });

  await page.goto("/roster");
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "Working" })).toHaveCount(2);
  await expect(rows.filter({ hasText: "Idle" })).toHaveCount(1);
  await expect(page.getByText("2 working")).toBeVisible();
  await shot(page, testInfo, "01-roster-light");

  // Stale and dead need hours of quiet, so these two entries are added to the
  // server's real answer.
  await page.route(/\/roster$/, async (route) => {
    if (route.request().resourceType() === "document") return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Record<string, unknown>[] };
    const [sample] = body.agents as [{ run: Record<string, unknown> }];
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    body.agents.push(
      {
        agent: "triager",
        state: "stale",
        run: { ...sample.run, id: 98, model: null, lastHeartbeatAt: hoursAgo(2.5) },
        heldIssue: null,
      },
      {
        agent: "night-shift",
        state: "dead",
        run: { ...sample.run, id: 99, lastHeartbeatAt: hoursAgo(13.5), endReason: "dead" },
        heldIssue: null,
      },
    );
    await route.fulfill({ response: res, json: body });
  });
  await page.reload();
  await expect(rows.filter({ hasText: "Stale" })).toContainText("2 h ago");
  await expect(rows.filter({ hasText: "Dead" })).toContainText("13 h ago");
  await shot(page, testInfo, "02-every-state-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "03-every-state-dark");

  await page.unroute(/\/roster$/);
  await page.route(/\/roster$/, (route) =>
    route.request().resourceType() === "document"
      ? route.continue()
      : route.fulfill({ json: { agents: [] } }),
  );
  await page.reload();
  await expect(page.getByText("No agents yet")).toBeVisible();
  await shot(page, testInfo, "04-no-agents-dark");
});
