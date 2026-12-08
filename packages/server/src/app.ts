import { createTestDatabase, type Database, notFound, VERSION } from "@ashlog/core";
import { ErrorSchema, errorResponse, handleError, newRouter } from "./errors.ts";
import { boardRoutes } from "./routes/boards.ts";
import { healthRoutes } from "./routes/health.ts";
import { issueRoutes } from "./routes/issues.ts";

export interface AppOptions {
  db: Database;
}

export function createApp({ db }: AppOptions) {
  const app = newRouter();
  app.openAPIRegistry.register("Error", ErrorSchema);
  app.onError(handleError);
  app.notFound((c) =>
    errorResponse(c, notFound(`No route for ${c.req.method} ${c.req.path}.`, "See openapi.json.")),
  );
  app.route("/", healthRoutes(db));
  app.route("/", boardRoutes(db));
  app.route("/", issueRoutes(db));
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
