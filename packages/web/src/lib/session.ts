import { queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { ApiError, api, ok } from "./api.ts";

export type BrowserSession = InferResponseType<typeof api.session.$get, 200>;

export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: async () => ok<BrowserSession>(await api.session.$get()),
  retry: false,
  staleTime: 60_000,
});

/**
 * What the sign-in field holds. API tokens start with `ashlog_`; anything else is
 * taken as the one-time setup code the server printed on a fresh install.
 */
export function signInBody(secret: string): { token: string } | { code: string } {
  const value = secret.trim();
  return value.startsWith("ashlog_") ? { token: value } : { code: value };
}

export async function signIn(secret: string) {
  return ok<BrowserSession>(await api.session.$post({ json: signInBody(secret) }));
}

export async function signOut() {
  const res = await api.session.$delete();
  if (!res.ok) await ok(res);
}

/**
 * Where to go after signing in. Only a path on this site is followed, so a
 * crafted sign-in link cannot send the person elsewhere.
 */
export function safeRedirect(target: unknown): string {
  if (typeof target !== "string" || !target.startsWith("/") || target.startsWith("//")) return "/";
  if (target.startsWith("/\\") || target.startsWith("/sign-in")) return "/";
  return target;
}

export { ApiError };
