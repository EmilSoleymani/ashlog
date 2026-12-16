import type { AppType } from "@ashlog/server";
import { hc } from "hono/client";

/**
 * The typed API client (ADR 0011). Its types come from the server's routes, so
 * a renamed field or route breaks the web typecheck. Requests carry the
 * HttpOnly browser session cookie (ADR 0019); page script never sees a secret.
 */
export const api = hc<AppType>(globalThis.location?.origin ?? "http://127.0.0.1:3000", {
  init: { credentials: "same-origin" },
});

/** An error answer from the API, with its status and Ashlog error body. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string;
  /** On a version conflict, the thing as it is now on the server. */
  readonly current: unknown;

  constructor(
    status: number,
    body: { code?: string; message?: string; hint?: string; current?: unknown },
  ) {
    super(body.message ?? `The server answered ${status}.`);
    this.name = "ApiError";
    this.status = status;
    this.code = body.code ?? "unknown";
    this.hint = body.hint ?? "";
    this.current = body.current;
  }
}

/** Throws an ApiError for a non-2xx answer, otherwise returns its JSON body. */
export async function ok<T>(res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body as ConstructorParameters<typeof ApiError>[1]);
  return body as T;
}

/** True for the answer that means "not signed in": the UI goes back to sign-in. */
export function isSignedOut(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}
