#!/usr/bin/env node
import { parseArgs } from "node:util";
import { startServer } from "@ashlog/server";
import { checkServer, resolveShimOptions, runShim, ShimError } from "./mcp.ts";
import { resolveOptions } from "./options.ts";

if (process.argv[2] === "mcp") {
  await mcpCommand(process.argv.slice(3));
  process.exit(0);
}

/** `ashlog mcp`: MCP over stdio, forwarded to a running server's /mcp. */
async function mcpCommand(args: string[]): Promise<void> {
  try {
    const { values } = parseArgs({
      args,
      options: {
        url: { type: "string" },
        token: { type: "string" },
        run: { type: "string" },
      },
    });
    const options = resolveShimOptions(values, process.env);
    await checkServer(options);
    await runShim(options);
  } catch (err) {
    const message = err instanceof ShimError ? err.message : `failed: ${(err as Error).message}`;
    process.stderr.write(`ashlog mcp: ${message}\n`);
    process.exit(1);
  }
}

const { values } = parseArgs({
  options: {
    port: { type: "string", short: "p" },
    host: { type: "string" },
    db: { type: "string" },
    "tls-cert": { type: "string" },
    "tls-key": { type: "string" },
    "trust-proxy": { type: "boolean" },
  },
});

let server: Awaited<ReturnType<typeof startServer>>;
try {
  server = await startServer(resolveOptions(values, process.env));
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
if (server.backupPath) console.log(`Saved a copy of the database to ${server.backupPath}`);
console.log(`Ashlog is running at ${server.url}`);
if (server.setupCode) {
  console.log(
    `No person token yet. Sign in at ${server.url}/sign-in with this one-time setup code:\n` +
      `  ${server.setupCode}\n` +
      `or trade it for a person token:\n` +
      `  curl -s -X POST ${server.url}/setup/token -H 'content-type: application/json' ` +
      `-d '{"code":"${server.setupCode}"}'`,
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close().then(() => process.exit(0));
  });
}
