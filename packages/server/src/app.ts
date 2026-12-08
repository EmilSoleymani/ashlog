import { createTestDatabase, type Database, notFound, VERSION } from "@ashlog/core";
import { ErrorSchema, errorResponse, handleError, newRouter } from "./errors.ts";
import { healthRoutes } from "./routes/health.ts";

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
  return app;
}

export function openApiDocument() {
  return createApp({ db: createTestDatabase() }).getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "Ashlog API", version: VERSION },
  });
}
