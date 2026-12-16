// The Board view (#145): epic swimlanes by rank with No epic last, row headers
// with progress, blocked count and Update health, cards with badges and claims,
// a collapsed row, and a card opening the issue modal, in light and dark.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("board view with epic rows, in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const create = (body: object) =>
    ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, body).then((i) => i.key);
  const column = async (name: string) => {
    const { columns } = await ashlog.api<{ columns: { id: number; name: string }[] }>(
      "GET",
      `/boards/${board.key}/columns`,
    );
    return columns.find((c) => c.name === name)?.id;
  };
  await create({ type: "task", title: "Store the cookie", parent: story });
  const done = await create({ type: "task", title: "Hash the token", parent: story });
  await ashlog.api("POST", `/issues/${done}/move`, { columnId: await column("Done") });
  await ashlog.api("POST", `/issues/${story}/blocked-by`, { blocker: loose });
  await ashlog.api("POST", `/issues/${board.epic}/notes`, {
    kind: "update",
    body: "Going well.",
    health: "on_track",
  });
  const camera = await create({ type: "epic", title: "Isometric camera" });
  const shader = await create({ type: "story", title: "Dither shader", parent: camera });
  await create({ type: "spike", title: "Try vertex snapping", parent: camera });
  await ashlog.api("POST", `/issues/${shader}/move`, { columnId: await column("Done") });
  await ashlog.api("POST", `/issues/${camera}/notes`, {
    kind: "update",
    body: "Snapping looks off.",
    health: "at_risk",
  });
  await ashlog.api("POST", `/issues/${loose}/claim`);
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });

  await page.goto(`/b/${board.key}/board`);
  const lane = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  await expect(lane.getByRole("heading")).toContainText("On track");
  await expect(lane.getByRole("listitem", { name: new RegExp(story) })).toContainText("1/2 sub");
  await shot(page, testInfo, "01-board-light");

  await page.getByRole("button", { name: `Collapse ${camera} Isometric camera` }).click();
  await expect(
    page.getByRole("button", { name: `Expand ${camera} Isometric camera` }),
  ).toBeVisible();
  await shot(page, testInfo, "02-row-collapsed");

  await page.reload();
  await expect(
    page.getByRole("button", { name: `Expand ${camera} Isometric camera` }),
  ).toBeVisible();
  await shot(page, testInfo, "03-collapsed-after-reload");

  await lane
    .getByRole("listitem", { name: new RegExp(story) })
    .getByRole("link")
    .click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName(`Issue ${story}`);
  await shot(page, testInfo, "04-card-opens-modal");
  await page.keyboard.press("Escape");

  await useDarkTheme(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await shot(page, testInfo, "05-board-dark");
});
