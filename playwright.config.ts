import { defineConfig, devices } from "@playwright/test";

// Two projects (ADR 0012). `pnpm e2e` runs e2e/ on every PR; `pnpm proof` runs
// the proof specs under proof/ with screenshots and video on, into the
// git-ignored proof-results/. The fixtures in e2e/fixtures.ts start a real
// server per worker on a temporary database; it serves the built SPA, so both
// scripts build the web package first. Chromium only.
export default defineConfig({
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { ...devices["Desktop Chrome"], trace: "on-first-retry" },
  projects: [
    { name: "e2e", testDir: "e2e", outputDir: "test-results" },
    {
      name: "proof",
      testDir: "proof",
      outputDir: "proof-results",
      use: { screenshot: "on", video: "on" },
    },
  ],
});
