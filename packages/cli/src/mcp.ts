import type { Readable, Writable } from "node:stream";
import {
  type JSONRPCMessage,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { DEFAULT_HOST, DEFAULT_PORT } from "./options.ts";

export const DEFAULT_URL = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;
const RUN_HEADER = "ashlog-run";

export interface McpFlags {
  url?: string | undefined;
  token?: string | undefined;
  run?: string | undefined;
}

/** Where `ashlog mcp` forwards to and what it sends with every message. */
export interface ShimOptions {
  /** The server's /mcp endpoint. */
  endpoint: URL;
  token: string;
  /** Sent as the `Ashlog-Run` header, for an agent token whose run is already started. */
  run?: string | undefined;
}

/** A failure the shim reports on stderr, never on stdout (stdout carries only MCP). */
export class ShimError extends Error {}

export function resolveShimOptions(
  flags: McpFlags,
  env: Record<string, string | undefined>,
): ShimOptions {
  const token = (flags.token ?? env.ASHLOG_TOKEN ?? "").trim();
  if (!token) {
    throw new ShimError(
      "No API token. Set ASHLOG_TOKEN or pass --token (make one in Ashlog's settings or POST /tokens).",
    );
  }
  const raw = flags.url ?? env.ASHLOG_URL ?? DEFAULT_URL;
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    throw new ShimError(`Invalid server URL: ${raw}`);
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new ShimError(`The server URL must start with http:// or https://, got ${raw}`);
  }
  const endpoint = new URL(`${base.pathname.replace(/\/+$/, "")}/mcp`, base);
  const run = flags.run ?? env.ASHLOG_RUN;
  return { endpoint, token, run: run || undefined };
}

function headers({ token, run }: ShimOptions): Record<string, string> {
  return { authorization: `Bearer ${token}`, ...(run ? { [RUN_HEADER]: run } : {}) };
}

/**
 * Checks the server answers and takes the token before any MCP traffic, so a
 * client sees a clear startup failure instead of a hung connection.
 */
export async function checkServer(options: ShimOptions, fetchFn = fetch): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn(options.endpoint, {
      method: "POST",
      headers: {
        ...headers(options),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" }),
    });
  } catch (err) {
    throw new ShimError(
      `Cannot reach the Ashlog server at ${options.endpoint.origin}: ${(err as Error).message}. Is it running?`,
    );
  }
  await res.body?.cancel();
  if (res.status === 401) {
    throw new ShimError(
      "The server refused the API token (unknown, revoked or expired). Check ASHLOG_TOKEN or --token.",
    );
  }
  if (res.status === 429) {
    throw new ShimError("Too many bad tokens from this address; wait a few minutes and try again.");
  }
  if (res.status === 404) {
    throw new ShimError(`No MCP endpoint at ${options.endpoint}. Is that an Ashlog server?`);
  }
  if (!res.ok) {
    throw new ShimError(`The server answered ${res.status} at ${options.endpoint}.`);
  }
}

export interface ShimIo {
  stdin?: Readable;
  stdout?: Writable;
  log?: (message: string) => void;
  fetch?: typeof fetch;
}

/**
 * Forwards every MCP message read on stdin to the server's /mcp and writes
 * every message the server sends back on stdout. Resolves when stdin closes.
 */
export async function runShim(options: ShimOptions, io: ShimIo = {}): Promise<void> {
  const log = io.log ?? ((m: string) => process.stderr.write(`ashlog mcp: ${m}\n`));
  const stdout = io.stdout ?? process.stdout;
  // Reads stdin's newline-delimited messages. Answers are written straight to
  // stdout instead, because the transport refuses to send once stdin closed.
  const local = new StdioServerTransport(io.stdin, stdout);
  const write = (message: JSONRPCMessage) =>
    new Promise<void>((resolve, reject) => {
      stdout.write(`${JSON.stringify(message)}\n`, (err) => (err ? reject(err) : resolve()));
    });
  const remote = new StreamableHTTPClientTransport(options.endpoint, {
    requestInit: { headers: headers(options) },
    ...(io.fetch ? { fetch: io.fetch } : {}),
  });
  // Requests still waiting on the server: stdin may close (a piped script)
  // before their answers arrive, and those answers must still reach stdout.
  const pending = new Set<string | number>();
  let drained: (() => void) | undefined;
  const settle = (id: string | number) => {
    pending.delete(id);
    if (pending.size === 0) drained?.();
  };
  const done = new Promise<void>((resolve) => {
    local.onclose = () => {
      const finish = () => {
        remote.close().finally(resolve);
      };
      if (pending.size === 0) finish();
      else drained = finish;
    };
  });
  remote.onmessage = (message) => {
    write(message)
      .catch((err: Error) => log(`could not write to stdout: ${err.message}`))
      .finally(() => {
        if ("id" in message && message.id !== undefined && !("method" in message))
          settle(message.id);
      });
  };
  remote.onerror = (err) => log(err.message);
  local.onerror = (err) => log(err.message);
  local.onmessage = (message) => {
    const request = "method" in message && "id" in message ? message : undefined;
    if (request) pending.add(request.id);
    remote.send(message).catch((err: Error) => {
      const reason =
        err instanceof SdkHttpError && err.status === 401
          ? "The server refused the API token (unknown, revoked or expired)."
          : `The Ashlog server failed: ${err.message}`;
      log(reason);
      if (!request) return;
      // Answer a request the server never did, so the client does not wait forever.
      write({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: reason } }).finally(
        () => settle(request.id),
      );
    });
  };
  await remote.start();
  await local.start();
  return done;
}
