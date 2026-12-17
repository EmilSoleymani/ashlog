import { expect, type Locator, type Page } from "@playwright/test";

// Pointer drags on the Board view (#147), shared by the e2e test and the proof
// spec. Run them in a viewport tall enough for the whole board: a drag near the
// window's edge scrolls the page, which moves the target from under the pointer.

/** Waits until the last drop has landed and the server has answered it. */
export async function settled(page: Page): Promise<void> {
  await expect(page.locator("[data-dragging]")).toHaveCount(0);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

/** Where `carry` aims: a share of the target's height, and whether to chase it when the board reflows. */
export interface Aim {
  /** 0 is the target's top edge, 1 its bottom; 0.5 by default. */
  where?: number;
  /**
   * Follow the target if it moves while the card is carried: a card leaving a
   * row can shrink it and move the rows below. Leave off when the target is a
   * card that steps aside for the dragged one, or the pointer would chase it.
   */
  follow?: boolean;
}

/**
 * Picks a card up by its grip and carries it over `target`, in small steps as
 * a person would, leaving the button held.
 */
export async function carry(page: Page, card: string, target: Locator, aim: Aim = {}) {
  const where = aim.where ?? 0.5;
  await settled(page);
  await target.scrollIntoViewIfNeeded();
  const grip = page.getByRole("button", { name: `Drag ${card}` });
  await grip.scrollIntoViewIfNeeded();
  const from = await grip.boundingBox();
  if (!from) throw new Error(`Cannot drag ${card}: not on screen`);
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y + 8, { steps: 4 });
  // Measure the target once picked up, before any card moves aside for the drag.
  let at = { x, y };
  for (let tries = aim.follow ? 4 : 1; tries > 0; tries--) {
    const box = await target.boundingBox();
    if (!box) throw new Error(`Cannot drag ${card}: the target is not on screen`);
    const to = { x: box.x + box.width / 2, y: box.y + box.height * where };
    if (Math.abs(to.x - at.x) < 3 && Math.abs(to.y - at.y) < 3) break;
    await page.mouse.move(to.x, to.y, { steps: at.x === x ? 20 : 5 });
    at = to;
  }
  await page.mouse.move(at.x + 1, at.y + 1, { steps: 2 });
}

/** Drags a card by its grip and drops it on `target`. */
export async function drag(page: Page, card: string, target: Locator, aim: Aim = {}) {
  await carry(page, card, target, aim);
  await page.mouse.up();
}
