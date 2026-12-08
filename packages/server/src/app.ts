import { VERSION } from "@ashlog/core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { healthRoutes } from "./routes/health.ts";

export function createApp() {
  const app = new OpenAPIHono();
  app.route("/", healthRoutes());
  return app;
}

export function openApiDocument() {
  return createApp().getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "Ashlog API", version: VERSION },
  });
}
