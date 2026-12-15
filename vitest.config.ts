import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/*",
      // The rules of the CI scripts (scripts/ui-proof.ts).
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"] } },
    ],
    passWithNoTests: true,
  },
});
