import { defineProject } from "vitest/config";

// node:sqlite is still experimental on Node 24 and warns in every test worker.
export default defineProject({
  test: { name: "server", execArgv: ["--disable-warning=ExperimentalWarning"] },
});
