import { createTestDatabase, type Database, DEFAULT_PERSON, notFound, VERSION } from "@ashlog/core";
import { ErrorSchema, errorResponse, handleError, newRouter } from "./errors.ts";
import { activityRoutes } from "./routes/activity.ts";
import { boardRoutes } from "./routes/boards.ts";
import { commentRoutes } from "./routes/comments.ts";
import { epicNoteRoutes } from "./routes/epic-notes.ts";
import { healthRoutes } from "./routes/health.ts";
import { issueRoutes } from "./routes/issues.ts";
import { labelRoutes } from "./routes/labels.ts";
import { searchRoutes } from "./routes/search.ts";

export interface AppOptions {
  db: Database;
}

export function createApp({ db }: AppOptions) {
  const app = newRouter();
  app.openAPIRegistry.register("Error", ErrorSchema);
  app.onError(handleError);
  // Until tokens land (phase 2), every request acts as the default owner.
  app.use(async (c, next) => {
    c.set("actor", DEFAULT_PERSON);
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
  app.doc31("/openapi.json", OPENAPI_CONFIG);
  return app;
}

const OPENAPI_CONFIG = {
  openapi: "3.1.0",
  info: { title: "Ashlog API", version: VERSION },
};

export function openApiDocument() {
  return createApp({ db: createTestDatabase() }).getOpenAPI31Document(OPENAPI_CONFIG);
}
