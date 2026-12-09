import { isIP } from "node:net";
import { AshlogError } from "./errors.ts";

/** Whether a host name or address only reaches this machine. */
export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (isIP(h) === 4) return h.startsWith("127.");
  return h === "::1" || h === "::ffff:127.0.0.1";
}

export interface ListenSafety {
  /** The server serves HTTPS itself. */
  tls?: boolean | undefined;
  /** The owner says a proxy in front of Ashlog terminates TLS. */
  trustProxy?: boolean | undefined;
}

/**
 * Ashlog listens on loopback by default; any other address carries tokens in
 * the clear unless it has TLS or sits behind a trusted proxy (ADR 0009).
 */
export function checkListenAddress(host: string, { tls, trustProxy }: ListenSafety = {}): void {
  if (isLoopbackHost(host) || tls || trustProxy) return;
  throw new Error(
    `Refusing to listen on ${host} without TLS: tokens would cross the network in the clear. ` +
      "Listen on 127.0.0.1, give --tls-cert and --tls-key, or pass --trust-proxy " +
      "(ASHLOG_TRUST_PROXY=1) when a proxy in front of Ashlog terminates TLS.",
  );
}

/**
 * The DNS-rebinding guard on /mcp: a browser's Origin must be a loopback page
 * or one the owner allowed. Callers that send no Origin (agents, CLIs) pass.
 */
export function checkOrigin(origin: string | undefined, allowed: readonly string[] = []): void {
  if (origin === undefined) return;
  let url: URL | undefined;
  try {
    url = new URL(origin);
  } catch {
    url = undefined;
  }
  if (url && (isLoopbackHost(url.hostname) || allowed.includes(url.origin))) return;
  throw new AshlogError(
    "origin_not_allowed",
    `Requests from ${origin} are not allowed.`,
    "Call from a client without an Origin header, or add the origin to ASHLOG_ALLOWED_ORIGINS.",
  );
}
