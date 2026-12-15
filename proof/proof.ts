// Helpers for proof specs (ADR 0012). A proof spec walks one feature the way a
// person would and names a screenshot at every step that matters. Video is on
// for the whole spec (see playwright.config.ts), so the steps between shots are
// recorded too.
import type { Page, TestInfo } from "@playwright/test";

/** Saves a full-page screenshot as `<name>.png` in the test's output folder. */
export async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
}

/**
 * Switches the page to the dark theme by setting the OS to dark, which the app
 * follows until the person picks a theme with the toggle.
 */
export async function useDarkTheme(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: "dark" });
}
