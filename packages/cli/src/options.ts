import type { StartOptions } from "@ashlog/server";

export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = "127.0.0.1";

export function resolveOptions(
  flags: { port?: string | undefined; host?: string | undefined },
  env: Record<string, string | undefined>,
): StartOptions {
  const rawPort = flags.port ?? env.ASHLOG_PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${rawPort}`);
  }
  return { port, hostname: flags.host ?? env.ASHLOG_HOST ?? DEFAULT_HOST };
}
