import {
  BrowserSessionSchema as CoreBrowserSessionSchema,
  SignInSchema as CoreSignInSchema,
  type Database,
  describeSession,
  notFound,
  signIn,
  signOut,
} from "@ashlog/core";
import { createRoute, type z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { clearSessionCookie, isSecureRequest, writeSessionCookie } from "../session-cookie.ts";

const BrowserSessionSchema = CoreBrowserSessionSchema.extend({}).openapi("BrowserSession");
const SignInSchema = CoreSignInSchema.clone().openapi("SignIn", {
  description:
    "Either the one-time setup code the server printed on a fresh install, or a person token.",
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);
const COOKIE =
  "Sets the HttpOnly, SameSite=Strict session cookie (`__Host-ashlog_session` and Secure over " +
  "TLS, `ashlog_session` on plain http). The cookie's secret never appears in a response body.";

const signInRoute = createRoute({
  method: "post",
  path: "/session",
  summary: "Sign in to the web UI: set the browser session cookie",
  description: `${COOKIE} A browser Origin, when sent, must be this server's own.`,
  security: [],
  request: { body: { required: true, content: { "application/json": { schema: SignInSchema } } } },
  responses: {
    201: json(BrowserSessionSchema, "Signed in; the cookie is set"),
    400: error("Neither or both of code and token (validation_failed)"),
    401: error("Wrong or used setup code, or an unknown, expired or revoked token (unauthorized)"),
    403: error("An agent token (person_only), or a foreign Origin (origin_not_allowed)"),
    429: error("Too many bad codes or tokens from this client (rate_limited)"),
  },
});

const getSessionRoute = createRoute({
  method: "get",
  path: "/session",
  summary: "The browser session this request's cookie carries",
  responses: {
    200: json(BrowserSessionSchema, "Who the session acts as, and when it ends"),
    404: error("The request was made with an API token, not the cookie (not_found)"),
  },
});

const signOutRoute = createRoute({
  method: "delete",
  path: "/session",
  summary: "Sign out: end this browser session and clear its cookie",
  responses: { 204: { description: "Signed out" } },
});

export function sessionRoutes(db: Database, { trustProxy = false } = {}) {
  return newRouter()
    .openapi(signInRoute, (c) => {
      const { secret, session } = signIn(db, c.req.valid("json"));
      writeSessionCookie(c, isSecureRequest(c, trustProxy), secret, session.expiresAt);
      return c.json(session, 201);
    })
    .openapi(getSessionRoute, (c) => {
      const secret = c.get("session");
      if (!secret) {
        throw notFound(
          "This request carries no browser session.",
          "GET /session answers for the web UI's cookie; API tokens have GET /tokens.",
        );
      }
      return c.json(describeSession(db, secret), 200);
    })
    .openapi(signOutRoute, (c) => {
      const secret = c.get("session");
      if (secret) signOut(db, secret);
      clearSessionCookie(c, isSecureRequest(c, trustProxy));
      return c.body(null, 204);
    });
}
