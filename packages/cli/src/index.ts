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

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close().then(() => process.exit(0));
  });
}
