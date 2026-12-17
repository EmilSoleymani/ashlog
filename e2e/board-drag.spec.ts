import { drag, settled } from "./board-drag.ts";
import { expect, startRun, test } from "./fixtures.ts";

// Drag and drop on the Board view (#147): each drop is one PATCH that sets the
// rank, column or epic and survives a reload; the keyboard moves cards across
// cells and rows; a refusal snaps the card back with the server's message.

// Tall enough that the whole board fits: a drag near the edge scrolls the page.
test.use({ viewport: { width: 1280, height: 1000 } });

test("dragging sets rank, column and epic, and they persist", async ({ page, board, ashlog }) => {
  const [story, task, loose] = board.issues as [string, string, string];
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });
  const patches: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH") patches.push(r.url());
  });

  await page.goto(`/b/${board.key}/board`);
  const epicLane = page.getByRole("region", { name: `${board.epic} Sign-in flow` });
  const noEpic = page.getByRole("region", { name: "No epic" });
  const toast = page.getByRole("status").filter({ hasText: /^Moved / });
  const inProgress = epicLane.getByRole("list", { name: /In progress$/ });
  await expect(inProgress.getByRole("listitem")).toHaveCount(1);

  // Into another epic's row and column: the loose card gets a parent and a status.
  await drag(page, loose, inProgress);
  await expect(toast).toContainText(`Moved ${loose} to In progress in ${board.epic} Sign-in flow.`);
  await expect(inProgress.getByRole("listitem")).toHaveCount(2);
  await expect(noEpic.getByRole("listitem")).toHaveCount(0);
  expect(patches).toHaveLength(1);

  // Within the cell: the agent's card goes past the other one and keeps its claim.
  await settled(page);
  const cards = inProgress.getByRole("listitem");
  const first = (await cards.first().getAttribute("aria-label"))?.startsWith(`${task} `);
  await drag(page, task, first ? cards.last() : cards.first(), {
    where: first ? 0.9 : 0.1,
  });
  await expect(toast).toContainText(`Moved ${task} within its cell.`);
  await expect(toast).toContainText(`night-loop (claude-code) holds ${task}.`);
  const order = first ? [loose, task] : [task, loose];
  await expect(cards.first()).toHaveAccessibleName(new RegExp(order[0] as string));
  await expect(cards.last()).toHaveAccessibleName(new RegExp(order[1] as string));

  // Out of the epic: No epic clears the parent.
  await drag(page, story, noEpic.getByRole("list").first(), { follow: true });
  await expect(toast).toContainText(`Moved ${story} to`);
  await expect(toast).toContainText("No epic.");

  await page.reload();
  await expect(inProgress.getByRole("listitem")).toHaveCount(2);
  await expect(cards.first()).toHaveAccessibleName(new RegExp(order[0] as string));
  await expect(cards.last()).toHaveAccessibleName(new RegExp(order[1] as string));
  await expect(noEpic.getByRole("listitem", { name: new RegExp(story) })).toBeVisible();
  const moved = await ashlog.api<{ parentKey: string | null }>("GET", `/issues/${loose}`);
  expect(moved.parentKey).toBe(board.epic);
});

test("keyboard dragging walks cells and rows in order", async ({ page, board, ashlog }) => {
  const [story, task] = board.issues as [string, string, string];
  // An empty epic between the full one and No epic, and a claimed card in In progress,
  // so the rows differ in height.
  const { key: lighting } = await ashlog.api<{ key: string }>(
    "POST",
    `/boards/${board.key}/issues`,
    { type: "epic", title: "Lighting" },
  );
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  await startRun(ashlog, "night-loop", { claim: board.key });
  await page.goto(`/b/${board.key}/board`);
  await expect(page.getByRole("region", { name: `${lighting} Lighting` })).toBeVisible();
  const toast = page.getByRole("status").filter({ hasText: /^Moved / });
  const cellOf = () =>
    page.locator(`li[aria-label^="${story} "]`).first().locator("..").getAttribute("aria-label");
  const press = async (key: string, cell: string) => {
    await page.keyboard.press(key);
    await expect.poll(cellOf).toBe(cell);
  };
  const epic = `${board.epic} Sign-in flow`;

  // Left and right stay in the row; up and down step one row at a time, empty rows included.
  await page.getByRole("button", { name: `Drag ${story}` }).focus();
  await page.keyboard.press("Space");
  await press("ArrowRight", `${epic}, In progress`);
  await press("ArrowLeft", `${epic}, Todo`);
  await press("ArrowLeft", `${epic}, Backlog`);
  await press("ArrowRight", `${epic}, Todo`);
  await press("ArrowDown", `${lighting} Lighting, Todo`);
  await press("ArrowRight", `${lighting} Lighting, In progress`);
  await press("ArrowDown", "No epic, In progress");
  await press("ArrowUp", `${lighting} Lighting, In progress`);
  await press("ArrowDown", "No epic, In progress");
  await page.keyboard.press("Space");
  await expect(toast).toContainText(`Moved ${story} to In progress in No epic.`);
  await page.reload();
  await expect(
    page
      .getByRole("region", { name: "No epic" })
      .getByRole("listitem", { name: new RegExp(story) }),
  ).toBeVisible();

  // Escape cancels: nothing is sent and the card stays.
  await settled(page);
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "PATCH") sent += 1;
  });
  await page.getByRole("button", { name: `Drag ${story}` }).focus();
  await page.keyboard.press("Space");
  await press("ArrowUp", `${lighting} Lighting, In progress`);
  await page.keyboard.press("Escape");
  await settled(page);
  await expect.poll(cellOf).toBe("No epic, In progress");
  expect(sent).toBe(0);
});

test("a drop into the card's own sub-issue's row snaps back", async ({ page, board, ashlog }) => {
  const loose = board.issues[2] as string;
  const { key: camera } = await ashlog.api<{ key: string }>("POST", `/boards/${board.key}/issues`, {
    type: "epic",
    title: "Isometric camera",
  });
  // The board must stay as loaded while the epic changes behind it, so live updates are off.
  await page.route(/\/events$/, (route) => route.abort());
  await page.goto(`/b/${board.key}/board`);
  const cameraLane = page.getByRole("region", { name: `${camera} Isometric camera` });
  await expect(cameraLane).toBeVisible();
  // After the board loaded, the epic becomes a story under the loose card.
  await ashlog.api("PATCH", `/issues/${camera}`, { type: "story", parent: loose });

  await drag(page, loose, cameraLane.getByRole("list").first(), { follow: true });
  await expect(page.getByRole("alert")).toContainText(
    `${loose} cannot sit under ${camera}: it would be its own ancestor`,
  );
  await expect(
    page
      .getByRole("region", { name: "No epic" })
      .getByRole("listitem", { name: new RegExp(loose) }),
  ).toBeVisible();
});
