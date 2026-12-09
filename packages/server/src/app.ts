import {
  type Actor,
  AshlogError,
  authorize,
  BadTokenLimiter,
  type ChannelContext,
  createTestDatabase,
  type Database,
  ephemeralSecretBox,
  notFound,
  requireRun,
  VERSION,
} from "@ashlog/core";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { ErrorSchema, errorResponse, handleError, newRouter } from "./errors.ts";
import { activityRoutes } from "./routes/activity.ts";
import { boardRoutes } from "./routes/boards.ts";
import { channelRoutes } from "./routes/channels.ts";
import { commentRoutes } from "./routes/comments.ts";
import { epicNoteRoutes } from "./routes/epic-notes.ts";
import { healthRoutes } from "./routes/health.ts";
import { issueRoutes } from "./routes/issues.ts";
import { labelRoutes } from "./routes/labels.ts";
import { runRoutes } from "./routes/runs.ts";
import { searchRoutes } from "./routes/search.ts";
import { tokenRoutes } from "./routes/tokens.ts";

export interface AppOptions {
  db: Database;
  /** Counts bad tokens per client; one per app unless a test passes its own. */
  limiter?: BadTokenLimiter;
  /**
   * Seals channel secrets and checks their destinations. The server passes the
   * key from ASHLOG_SECRET_KEY or the key file; left out, a random key that
   * lives as long as the app (tests).
   */
  channels?: ChannelContext;
}

/**
 * The only routes that answer without a token. Auth is deny-by-default: every
 * other route, including any added later, needs one (a test walks openapi.json).
 */
export const PUBLIC_ROUTES = ["GET /health", "POST /setup/token"] as const;
const SETUP_ROUTE = "POST /setup/token";
/** The one route an agent token calls without a run: the one that starts it. */
const START_RUN_ROUTE = "POST /runs";
/** Where a call carries its run: this header, or the `run_id` query argument. */
export const RUN_HEADER = "ashlog-run";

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
  channels = { box: ephemeralSecretBox() },
}: AppOptions) {
  const app = newRouter();
  app.openAPIRegistry.register("Error", ErrorSchema);
  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", {
    type: "http",
    scheme: "bearer",
    description:
      "An API token. Every route needs one except GET /health and POST /setup/token. " +
      "An agent token's calls must also carry a live run (`Ashlog-Run` header or `run_id` " +
      "query argument), except POST /runs, which starts one.",
  });
  app.onError(handleError);
  app.use(async (c, next) => {
    const route = `${c.req.method} ${c.req.path}`;
    const client = clientAddress(c);
    if (route === SETUP_ROUTE) {
      limiter.check(client);
      await next();
      if (c.res.status === 401) limiter.fail(client);
      return;
    }
    if ((PUBLIC_ROUTES as readonly string[]).includes(route)) return next();
    const header = c.req.header("authorization");
    let actor: Actor;
    try {
      actor = authorize(db, header, c.req.method).actor;
    } catch (err) {
      if (header && err instanceof AshlogError && err.code === "unauthorized") {
        limiter.check(client);
        limiter.fail(client);
      }
      throw err;
    }
    if (route !== START_RUN_ROUTE) {
      actor = requireRun(db, actor, c.req.header(RUN_HEADER) ?? c.req.query("run_id"));
    }
    c.set("actor", actor);
    await next();
  });
  app.notFound((c) =>
    errorResponse(c, notFound(`No route for ${c.req.method} ${c.req.path}.`, "See openapi.json.")),
  );
  app.route("/", healthRoutes(db));
  app.route("/", boardRoutes(db));
  app.route("/", issueRoutes(db));
  app.route("/", labelRoutes(db));
  app.route("/", searchRoutes(db));
  app.route("/", commentRoutes(db));
  app.route("/", epicNoteRoutes(db));
  app.route("/", activityRoutes(db));
  app.route("/", tokenRoutes(db));
  app.route("/", runRoutes(db));
  app.route("/", channelRoutes(db, channels));
  app.doc31("/openapi.json", OPENAPI_CONFIG);
  return app;
}

const OPENAPI_CONFIG = {
  openapi: "3.1.0",
  info: { title: "Ashlog API", version: VERSION },
  security: [{ bearer: [] }],
};

export function openApiDocument() {
  return createApp({ db: createTestDatabase() }).getOpenAPI31Document(OPENAPI_CONFIG);
}
