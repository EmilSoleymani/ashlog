#!/usr/bin/env node
import { parseArgs } from "node:util";
import { startServer } from "@ashlog/server";
import { resolveOptions } from "./options.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", short: "p" },
    host: { type: "string" },
    db: { type: "string" },
  },
});

const server = await startServer(resolveOptions(values, process.env));
if (server.backupPath) console.log(`Saved a copy of the database to ${server.backupPath}`);
console.log(`Ashlog is running at ${server.url}`);
if (server.setupCode) {
  console.log(
    `No person token yet. Trade this one-time setup code for one:\n` +
      `  curl -s -X POST ${server.url}/setup/token -H 'content-type: application/json' ` +
      `-d '{"code":"${server.setupCode}"}'`,
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close().then(() => process.exit(0));
  });
}
