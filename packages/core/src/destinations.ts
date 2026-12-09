import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { AshlogError } from "./errors.ts";

/** Resolves a host name to every address it has. */
export type Resolver = (host: string) => Promise<string[]>;

export const resolveHost: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

// Private, loopback, link-local and other non-public ranges (ADR 0005).
const privateRanges = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3], // multicast, reserved and broadcast
] as const) {
  privateRanges.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  privateRanges.addSubnet(net, prefix, "ipv6");
}

/** True for an address no public receiver has. IPv4-mapped IPv6 is judged as IPv4. */
export function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) return isPrivateAddress(mapped[1]);
  const family = isIP(address);
  if (family === 0) return true;
  return privateRanges.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Checks that a notification channel may send to `url`: https, and, unless the
 * board allows private addresses, every address its host resolves to is public.
 */
export async function checkDestination(
  url: URL,
  allowPrivate: boolean,
  resolve: Resolver = resolveHost,
): Promise<void> {
  if (url.protocol !== "https:") {
    throw new AshlogError(
      "destination_not_https",
      `Notifications only go to https addresses, not ${url.protocol}//${url.host}.`,
      "Use the receiver's https:// URL.",
    );
  }
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await resolve(host);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) {
    throw new AshlogError(
      "destination_unresolvable",
      `${host} does not resolve to any address.`,
      "Check the host name in the URL.",
    );
  }
  const blocked = addresses.find(isPrivateAddress);
  if (blocked) {
    throw new AshlogError(
      "destination_private",
      `${host} resolves to ${blocked}, a private, loopback or link-local address.`,
      "Use a public receiver, or for one on your home network set allowPrivateDestinations " +
        "on the board (PATCH /boards/{key}).",
    );
  }
}
