import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

/**
 * The browser session cookie (ADR 0019). Over TLS it is `Secure` and carries the
 * `__Host-` prefix, so it is bound to this host and path `/` and no other site
 * can set it; on plain http (loopback) it cannot be `Secure`.
 */
export const SESSION_COOKIE = "ashlog_session";
export const SECURE_SESSION_COOKIE = `__Host-${SESSION_COOKIE}`;

/** Whether the browser reached Ashlog over TLS: directly, or through a trusted proxy. */
export function isSecureRequest(c: Context, trustProxy: boolean): boolean {
  if (new URL(c.req.url).protocol === "https:") return true;
  return trustProxy && c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
}

/** The host the browser sent the request to, for the session Origin check. */
export function requestHost(c: Context, trustProxy: boolean): string | undefined {
  const forwarded = trustProxy ? c.req.header("x-forwarded-host")?.split(",")[0]?.trim() : "";
  return forwarded || c.req.header("host");
}

function cookieName(secure: boolean): string {
  return secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}

export function readSessionCookie(c: Context, secure: boolean): string | undefined {
  return getCookie(c, cookieName(secure)) || undefined;
}

export function writeSessionCookie(
  c: Context,
  secure: boolean,
  secret: string,
  expiresAt: string,
): void {
  setCookie(c, cookieName(secure), secret, {
    path: "/",
    httpOnly: true,
    secure,
    sameSite: "Strict",
    expires: new Date(expiresAt),
  });
}

export function clearSessionCookie(c: Context, secure: boolean): void {
  deleteCookie(c, cookieName(secure), { path: "/", httpOnly: true, secure, sameSite: "Strict" });
}
