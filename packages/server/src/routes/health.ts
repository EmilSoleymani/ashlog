import { getHealth } from "@ashlog/core";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";

const HealthSchema = z
  .object({
    status: z.literal("ok"),
    version: z.string(),
  })
  .openapi("Health");

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  summary: "Check that the server is up",
  responses: {
    200: {
      description: "The server is up",
      content: { "application/json": { schema: HealthSchema } },
    },
  },
});

export function healthRoutes() {
  return new OpenAPIHono().openapi(healthRoute, (c) => c.json(getHealth(), 200));
}
