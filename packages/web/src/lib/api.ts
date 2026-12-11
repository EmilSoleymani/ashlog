import type { AppType } from "@ashlog/server";
import { hc } from "hono/client";

/**
 * The typed API client (ADR 0011). Its types come from the server's routes, so
 * a renamed field or route breaks the web typecheck. Browser sign-in adds the
 * credentials in a later ticket.
 */
export const api = hc<AppType>(globalThis.location?.origin ?? "http://127.0.0.1:3000");
