import {
  type Actor,
  AshlogError,
  agentProtocol,
  authorizeRequest,
  BadTokenLimiter,
  type ChannelContext,
  checkOrigin,
  checkSessionOrigin,
  createNotifier,
  createTestDatabase,
  type Database,
  ephemeralSecretBox,
  type Notifier,
  notFound,
  requireRun,
  VERSION,
} from "@ashlog/core";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createRoute, z } from "@hono/zod-openapi";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import { ErrorSchema, errorResponse, handleError, newRouter } from "./errors.ts";
import { type McpCaller, mcpHandler } from "./mcp.ts";
import { activityRoutes } from "./routes/activity.ts";
import { boardViewRoutes } from "./routes/board-view.ts";
import { boardRoutes } from "./routes/boards.ts";
import { channelRoutes } from "./routes/channels.ts";
import { commentRoutes } from "./routes/comments.ts";
import { epicNoteRoutes } from "./routes/epic-notes.ts";
import { githubConnectionRoutes } from "./routes/github-connections.ts";
import { healthRoutes } from "./routes/health.ts";
import { issueRoutes } from "./routes/issues.ts";
import { labelRoutes } from "./routes/labels.ts";
import { liveRoutes } from "./routes/live.ts";
import { needsReworkRoutes } from "./routes/needs-rework.ts";
import { prsInFlightRoutes } from "./routes/prs-in-flight.ts";
import { pullRequestRoutes } from "./routes/pull-requests.ts";
import { questionRoutes } from "./routes/questions.ts";
import { rosterRoutes } from "./routes/roster.ts";
import { runRoutes } from "./routes/runs.ts";
import { searchRoutes } from "./routes/search.ts";
import { sessionRoutes } from "./routes/sessions.ts";
import { tokenRoutes } from "./routes/tokens.ts";
import { watchedRepoRoutes } from "./routes/watched-repos.ts";
import {
  clearSessionCookie,
  isSecureRequest,
  readSessionCookie,
  requestHost,
} from "./session-cookie.ts";
import { webHandler } from "./web.ts";

export interface AppOptions {
  db: Database;
  /** Counts bad tokens per client; one per app unless a test passes its own. */
  limiter?: BadTokenLimiter;
  /** Browser origins allowed on /mcp besides loopback pages (ASHLOG_ALLOWED_ORIGINS). */
  allowedOrigins?: readonly string[];
  /**
   * Seals channel secrets and checks their destinations. The server passes the
   * key from ASHLOG_SECRET_KEY or the key file; left out, a random key that
   * lives as long as the app (tests).
   */
  channels?: ChannelContext;
  /**
   * Sends notifications and test messages. The server passes one that links to
   * its public URL; left out, one built on `channels` that links to the default address.
   */
  notifier?: Notifier;
  /**
   * The built SPA (`packages/web/dist`), served ahead of auth on the routes in
   * WEB_PUBLIC_ROUTES. Left out, or not built, the app serves the API only.
   */
  webRoot?: string;
  /**
   * A proxy in front terminates TLS: trust its X-Forwarded-Proto and
   * X-Forwarded-Host when setting and checking the browser session cookie.
   */
  trustProxy?: boolean;
  /** The GitHub API base URL; left out, ASHLOG_GITHUB_API_URL from the channels' env, else github.com. */
  githubApiUrl?: string;
  /** How often live update streams send their keep-alive comment; tests shorten it. */
  heartbeatMs?: number;
}

/** Where message links point when no public URL is given. */
export const DEFAULT_PUBLIC_URL = "http://127.0.0.1:3000";

/**
 * The only routes that answer without a token. Auth is deny-by-default: every
 * other route, including any added later, needs one (a test walks openapi.json).
 */
export const PUBLIC_ROUTES = [
  "GET /health",
  "POST /setup/token",
  "POST /session",
  // GitHub has no token: the core checks each delivery's signature (ADR 0006).
  "POST /github/webhooks",
] as const;
/** Public routes that take a secret: bad attempts count toward the rate limit. */
const SECRET_ROUTES = ["POST /setup/token", "POST /session"];
const SIGN_IN_ROUTE = "POST /session";
/** The one route an agent token calls without a run: the one that starts it. */
const START_RUN_ROUTE = "POST /runs";
/** Where a call carries its run: this header, or the `run_id` query argument. */
export const RUN_HEADER = "ashlog-run";
/**
 * MCP is always POST, so /mcp is authorized as a read: each tool says which
 * token kinds may call it, and its run is checked per tool call.
 */
export const MCP_PATH = "/mcp";

function clientAddress(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "local"; // app.request() in tests has no socket
  }
}

export function createApp({
  db,
  limiter = new BadTokenLimiter(),
  allowedOrigins = [],
  channels = { box: ephemeralSecretBox() },
  notifier = createNotifier(db, channels, { publicUrl: DEFAULT_PUBLIC_URL }),
  webRoot,
  trustProxy = false,
  heartbeatMs,
  githubApiUrl,
}: AppOptions) {
  const app = newRouter();
  const mcp = mcpHandler(db, notifier);
  app.openAPIRegistry.register("Error", ErrorSchema);
  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", {
    type: "http",
    scheme: "bearer",
    description:
      "An API token. Every route needs one, or the web UI's browser session cookie, except " +
      "GET /health, POST /setup/token, POST /session and POST /github/webhooks (signed by GitHub). " +
      "An agent token's calls must also carry a live run (`Ashlog-Run` header or `run_id` " +
      "query argument), except POST /runs, which starts one.",
  });
  app.onError(handleError);
  if (webRoot) app.use(webHandler(webRoot));
  app.use(async (c, next) => {
    const route = `${c.req.method} ${c.req.path}`;
    const client = clientAddress(c);
    if (SECRET_ROUTES.includes(route)) {
      if (route === SIGN_IN_ROUTE) {
        checkSessionOrigin(c.req.header("origin"), requestHost(c, trustProxy), allowedOrigins, {
          required: false,
        });
      }
      limiter.check(client);
      await next();
      if (c.res.status === 401 || c.res.status === 403) limiter.fail(client);
      return;
    }
    if ((PUBLIC_ROUTES as readonly string[]).includes(route)) return next();
    const isMcp = c.req.path === MCP_PATH;
    if (isMcp) checkOrigin(c.req.header("origin"), allowedOrigins);
    const header = c.req.header("authorization");
    const secure = isSecureRequest(c, trustProxy);
    // MCP clients are not browsers: /mcp takes API tokens only.
    const session = isMcp ? undefined : readSessionCookie(c, secure);
    let actor: Actor;
    let readOnly: boolean;
    let via: "token" | "browser_session";
    try {
      ({ actor, readOnly, via } = authorizeRequest(db, {
        authorization: header,
        session,
        method: isMcp ? "GET" : c.req.method,
        origin: c.req.header("origin"),
        host: requestHost(c, trustProxy),
        allowedOrigins,
      }));
    } catch (err) {
      if ((header || session) && err instanceof AshlogError && err.code === "unauthorized") {
        // A dead session's cookie is cleared, so the browser stops sending it.
        if (session && !header) clearSessionCookie(c, secure);
        limiter.check(client);
        limiter.fail(client);
      }
      throw err;
    }
    if (via === "browser_session") c.set("session", session);
    const run = c.req.header(RUN_HEADER) ?? c.req.query("run_id");
    if (isMcp) {
      return mcp.fetch(c.req.raw, { authInfo: mcpAuth(header, { actor, readOnly, run }) });
    }
    if (route !== START_RUN_ROUTE) actor = requireRun(db, actor, run);
    c.set("actor", actor);
    await next();
  });
  app.notFound((c) =>
    errorResponse(c, notFound(`No route for ${c.req.method} ${c.req.path}.`, "See openapi.json.")),
  );
  // Chained, so the returned app's type carries every route for the web's typed client.
  const api = app
    .route("/", healthRoutes(db))
    .route("/", boardRoutes(db))
    .route("/", issueRoutes(db))
    .route("/", boardViewRoutes(db))
    .route("/", labelRoutes(db))
    .route("/", searchRoutes(db))
    .route("/", questionRoutes(db))
    .route("/", needsReworkRoutes(db))
    .route("/", prsInFlightRoutes(db))
    .route("/", rosterRoutes(db))
    .route("/", commentRoutes(db))
    .route("/", epicNoteRoutes(db))
    .route("/", activityRoutes(db))
    .route("/", liveRoutes(db, heartbeatMs === undefined ? {} : { heartbeatMs }))
    .route("/", tokenRoutes(db))
    .route("/", sessionRoutes(db, { trustProxy }))
    .route("/", runRoutes(db, notifier))
    .route("/", watchedRepoRoutes(db))
    .route("/", pullRequestRoutes(db));
  app.openAPIRegistry.registerPath(MCP_ROUTE_DOC);
  const routes = api
    .openapi(agentProtocolRoute, (c) =>
      c.text(agentProtocol(), 200, { "content-type": "text/markdown; charset=utf-8" }),
    )
    .route("/", channelRoutes(db, channels, notifier))
    .route(
      "/",
      githubConnectionRoutes(db, {
        box: channels.box,
        ...(channels.env ? { env: channels.env } : {}),
        ...(githubApiUrl ? { apiUrl: githubApiUrl } : {}),
      }),
    );
  app.doc31("/openapi.json", OPENAPI_CONFIG);
  return routes;
}

/** The API's routes and types, for Hono's typed client (`hc<AppType>`). */
export type AppType = ReturnType<typeof createApp>;

function mcpAuth(header: string | undefined, caller: McpCaller): AuthInfo {
  const token = header?.replace(/^Bearer\s+/i, "").trim() ?? "";
  return { token, clientId: caller.actor.id, scopes: [], extra: { ...caller } };
}

const MCP_ROUTE_DOC = {
  method: "post",
  path: MCP_PATH,
  summary: "MCP over Streamable HTTP (stateless): the workflow tools this token may use",
  description:
    "JSON-RPC as the MCP spec (2026-07-28) defines it. Any token may call it, read-only ones " +
    "too; tools/list shows only the tools the token may use. A browser Origin must be a " +
    "loopback page or in ASHLOG_ALLOWED_ORIGINS.",
  responses: {
    200: { description: "A JSON-RPC response, or an SSE stream for this one request" },
    401: {
      description: "No valid token",
      content: { "application/json": { schema: ErrorSchema } },
    },
    403: {
      description: "A browser Origin that is not allowed (origin_not_allowed)",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
} as const;

const agentProtocolRoute = createRoute({
  method: "get",
  path: "/agent-protocol",
  summary: "The agent protocol in Markdown: the same text as the MCP server instructions",
  responses: {
    200: {
      description: "Claiming, runs, hand-back, questions, tiers, write limits and error codes",
      content: { "text/markdown": { schema: z.string() } },
    },
  },
});

const OPENAPI_CONFIG = {
  openapi: "3.1.0",
  info: { title: "Ashlog API", version: VERSION },
  security: [{ bearer: [] }],
};

export function openApiDocument() {
  return createApp({ db: createTestDatabase() }).getOpenAPI31Document(OPENAPI_CONFIG);
}
