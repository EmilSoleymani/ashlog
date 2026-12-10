import type { StartOptions } from "@ashlog/server";

export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_DB = "ashlog.db";

export interface Flags {
  port?: string | undefined;
  host?: string | undefined;
  db?: string | undefined;
  "tls-cert"?: string | undefined;
  "tls-key"?: string | undefined;
  "trust-proxy"?: boolean | undefined;
}

export function resolveOptions(
  flags: Flags,
  env: Record<string, string | undefined>,
): StartOptions {
  const rawPort = flags.port ?? env.ASHLOG_PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${rawPort}`);
  }
  const cert = flags["tls-cert"] ?? env.ASHLOG_TLS_CERT;
  const key = flags["tls-key"] ?? env.ASHLOG_TLS_KEY;
  if ((cert === undefined) !== (key === undefined)) {
    throw new Error("Give both --tls-cert and --tls-key, or neither.");
  }
  const origins = (env.ASHLOG_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return {
    port,
    hostname: flags.host ?? env.ASHLOG_HOST ?? DEFAULT_HOST,
    dbPath: flags.db ?? env.ASHLOG_DB ?? DEFAULT_DB,
    tls: cert && key ? { cert, key } : undefined,
    trustProxy: flags["trust-proxy"] === true || env.ASHLOG_TRUST_PROXY === "1",
    allowedOrigins: origins,
    publicUrl: env.ASHLOG_PUBLIC_URL || undefined,
  };
}
