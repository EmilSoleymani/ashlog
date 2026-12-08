// Starts the ashlog CLI, waits for GET /health to answer ok, then stops it.
// Used by main CI on every OS; run locally with `node scripts/smoke-health.ts`.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const port = process.env.ASHLOG_PORT ?? "3999";
const cli = fileURLToPath(new URL("../packages/cli/src/index.ts", import.meta.url));
const child = spawn(process.execPath, [cli, "--port", port], { stdio: "inherit" });

let ok = false;
for (let attempt = 0; attempt < 60 && !ok; attempt++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    const body = (await res.json()) as { status?: string };
    ok = res.ok && body.status === "ok";
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}

child.kill();
if (!ok) {
  console.error("/health did not answer ok within 30 seconds");
  process.exit(1);
}
console.log("/health answered ok");
