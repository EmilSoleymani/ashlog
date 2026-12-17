import { defineProject } from "vitest/config";

// node:sqlite is still experimental on Node 24 and warns in every test worker.
// CI runners (Windows above all) can be several times slower than a laptop, so
// heavy tests get 15s there instead of Vitest's default 5s, and setup hooks
// 30s instead of 10s.
export default defineProject({
  test: {
    name: "server",
    execArgv: ["--disable-warning=ExperimentalWarning"],
    testTimeout: process.env.CI ? 15_000 : 5_000,
    hookTimeout: process.env.CI ? 30_000 : 10_000,
  },
});
