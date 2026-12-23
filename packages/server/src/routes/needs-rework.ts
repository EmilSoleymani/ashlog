import {
  ReworkItemSchema as CoreReworkItemSchema,
  ReworkPageSchema as CoreReworkPageSchema,
  ReworkQuerySchema as CoreReworkQuerySchema,
  type Database,
  reworkIssues,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { PullRequestSchema } from "./pull-requests.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const ReworkItemSchema = CoreReworkItemSchema.extend({
  linkedPullRequests: z.array(PullRequestSchema).openapi({
    description: "Its linked pull requests as Ashlog last saw them on GitHub",
  }),
  reviews: CoreReworkItemSchema.shape.reviews.clone().openapi({
    description: "The changes-requested reviews since its last done hand-back, oldest first",
  }),
}).openapi("ReworkItem");

const ReworkPageSchema = CoreReworkPageSchema.extend({
  issues: z.array(ReworkItemSchema).openapi({
    description: "Highest rank first; one being reworked stays listed, with its claim",
  }),
  total: CoreReworkPageSchema.shape.total
    .clone()
    .openapi({ description: "Every issue that needs rework, across all pages, for a badge" }),
  nextCursor: CoreReworkPageSchema.shape.nextCursor
    .clone()
    .openapi({ description: "Pass back as cursor for the next page; null on the last page" }),
}).openapi("ReworkPage");

const needsReworkRoute = createRoute({
  method: "get",
  path: "/needs-rework",
  summary: "The Needs rework view: every issue that needs rework across boards, 25 a page",
  request: {
    query: z.object({
      cursor: CoreReworkQuerySchema.shape.cursor.clone().openapi({
        param: { name: "cursor", in: "query" },
        description: "The nextCursor of the previous page",
      }),
    }),
  },
  responses: {
    200: {
      description: "A page of issues that need rework, with their pull requests and reviews",
      content: { "application/json": { schema: ReworkPageSchema } },
    },
    400: {
      description: "An invalid cursor (validation_failed)",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function needsReworkRoutes(db: Database) {
  return newRouter().openapi(needsReworkRoute, (c) =>
    c.json(reworkIssues(db, c.req.valid("query")), 200),
  );
}
