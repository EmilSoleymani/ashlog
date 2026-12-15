import { queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, ok } from "./api.ts";

export type Token = InferResponseType<typeof api.tokens.$get, 200>["tokens"][number];
export type CreatedToken = InferResponseType<typeof api.tokens.$post, 201>;

/** The person's tokens that are not revoked, oldest first. */
export const tokensQuery = queryOptions({
  queryKey: ["tokens"],
  queryFn: async () => (await ok<{ tokens: Token[] }>(await api.tokens.$get())).tokens,
});

/**
 * The expiries the create dialog offers. One must be picked (ADR 0009): 90 days
 * by default, at most a year, or never behind a red warning.
 */
export const EXPIRY_CHOICES = [
  { value: "7", days: 7, label: "7 days" },
  { value: "30", days: 30, label: "30 days" },
  { value: "90", days: 90, label: "90 days" },
  { value: "180", days: 180, label: "180 days" },
  { value: "365", days: 365, label: "1 year" },
  { value: "never", days: null, label: "Never (not recommended)" },
] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number]["value"];
export const DEFAULT_EXPIRY: ExpiryChoice = "90";

const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** A day as the settings page shows it: `Mar 15, 2027`. */
export function day(time: string): string {
  return DATE.format(new Date(time));
}

export interface ExpiryStatus {
  label: string;
  /** danger: red (never expires, or expired); warn: under a week left. */
  tone: "danger" | "warn" | "normal";
}

/** How a token's expiry reads in the list, from the server's warnings. */
export function expiryStatus(
  token: Pick<Token, "expiresAt" | "warnings">,
  now: Date,
): ExpiryStatus {
  if (token.expiresAt === null) return { label: "Never expires", tone: "danger" };
  if (Date.parse(token.expiresAt) <= now.getTime()) {
    return { label: `Expired ${day(token.expiresAt)}`, tone: "danger" };
  }
  if (token.warnings.includes("expires_soon")) {
    return { label: `Expires soon: ${day(token.expiresAt)}`, tone: "warn" };
  }
  return { label: day(token.expiresAt), tone: "normal" };
}
