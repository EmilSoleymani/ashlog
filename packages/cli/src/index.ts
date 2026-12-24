#!/usr/bin/env node
import { homedir } from "node:os";
import { ensureDataFolder, resolveDataLocation, VERSION } from "@ashlog/core";
import { startServer } from "@ashlog/server";
import {
  type Invocation,
  type McpFlags,
  mcpHelp,
  parseCommand,
  type ServeFlags,
  serveHelp,
  UsageError,
} from "./commands.ts";
import { checkServer, resolveShimOptions, runShim, ShimError } from "./mcp.ts";
import { resolveOptions } from "./options.ts";

const { command, flags } = readCommandLine();
if (command === "mcp") {
  // No process.exit(0) here: on Windows with Node 24.15, exiting right after the
  // HTTP transport closed crashed with exit code 0xC0000409 (a fast-fail abort,
  // likely libuv tearing down handles mid-exit). With stdin and the transport
  // closed, nothing holds the event loop, so the process ends on its own.
  if (flags.help) console.log(mcpHelp());
  else await mcpCommand(flags);
} else if (flags.help) {
  console.log(serveHelp());
} else if (flags.version) {
  console.log(VERSION);
} else {
  await serve(flags);
}

function readCommandLine(): Invocation {
  try {
    return parseCommand(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`ashlog: ${err.message}`);
    process.exit(1);
  }
}

/** `ashlog mcp`: MCP over stdio, forwarded to a running server's /mcp. */
async function mcpCommand(flags: McpFlags): Promise<void> {
  try {
    const options = resolveShimOptions(flags, process.env);
    await checkServer(options);
    await runShim(options);
  } catch (err) {
    const message = err instanceof ShimError ? err.message : `failed: ${(err as Error).message}`;
    process.stderr.write(`ashlog mcp: ${message}\n`);
    process.exit(1);
  }
}

/** `ashlog`: starts the server. */
async function serve(flags: ServeFlags): Promise<void> {
  let server: Awaited<ReturnType<typeof startServer>>;
  try {
    const { env, platform } = process;
    const data = resolveDataLocation(flags, {
      env,
      platform,
      home: homedir(),
      cwd: process.cwd(),
    });
    const options = resolveOptions(flags, env, data.dbPath);
    if (data.folder) ensureDataFolder(data.folder);
    // Before the start, which makes the database: the hint about an earlier
    // version's file would not come back if the start then failed.
    for (const message of data.messages) console.log(message);
    server = await startServer(options);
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
}
