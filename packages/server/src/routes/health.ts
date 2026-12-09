import { type Database, getHealth } from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { newRouter } from "../errors.ts";

const HealthSchema = z
  .object({
    status: z.literal("ok"),
    version: z.string(),
    schemaVersion: z.number().int().openapi({ description: "Migrations applied to the database" }),
  })
  .openapi("Health");

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  summary: "Check that the server is up",
  security: [],
  responses: {
    200: {
      description: "The server is up",
      content: { "application/json": { schema: HealthSchema } },
    },
  },
});

export function healthRoutes(db: Database) {
  return newRouter().openapi(healthRoute, (c) => c.json(getHealth(db), 200));
}
