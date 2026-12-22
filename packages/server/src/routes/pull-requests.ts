import {
  CiRollupSchema as CoreCiRollupSchema,
  PullRequestSchema as CorePullRequestSchema,
  type Database,
  getPullRequest,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const CiRollupSchema = CoreCiRollupSchema.extend({
  state: CoreCiRollupSchema.shape.state.clone().openapi({
    description:
      "failing when any check run or status fails, else pending while any is unfinished, else passing; none when the commit has no CI",
  }),
  failing: CoreCiRollupSchema.shape.failing.clone().openapi({
    description: "The names of the failing check runs and status contexts",
    example: ["unit tests"],
  }),
  statusesOnly: CoreCiRollupSchema.shape.statusesOnly.clone().openapi({
    description:
      "True when check runs are left out, because the connection is a fine-grained token, which can't read them",
  }),
}).openapi("CiRollup");

export const PullRequestSchema = CorePullRequestSchema.extend({
  repo: CorePullRequestSchema.shape.repo
    .clone()
    .openapi({ description: "owner/name", example: "octo/game" }),
  state: CorePullRequestSchema.shape.state.clone().openapi({
    description: "Null, like the fields after it, until Ashlog first sees it on GitHub",
  }),
  author: CorePullRequestSchema.shape.author
    .clone()
    .openapi({ description: "The GitHub login that opened it", example: "octo" }),
  agent: CorePullRequestSchema.shape.agent.clone().openapi({
    description:
      "The agent behind it: from the run that handed it back or linked it, else the run its Ashlog-Run trailer names; null when no run tells",
    example: "night-loop",
  }),
  reviewDecision: CorePullRequestSchema.shape.reviewDecision.clone().openapi({
    description:
      "changes_requested while any reviewer's request stands, else approved once someone approved; null before that. Read while it is open and linked to an issue",
  }),
  ci: CiRollupSchema.nullable().openapi({
    description:
      "The CI rollup of its head commit, read while it is open and linked to an issue; null until Ashlog has read that commit's CI",
  }),
}).openapi("PullRequest");

const getRoute = createRoute({
  method: "get",
  path: "/pull-requests/{owner}/{name}/{number}",
  summary: "Get a pull request as Ashlog last saw it, with its CI rollup",
  request: {
    params: z.object({
      owner: z.string().openapi({ param: { name: "owner", in: "path" }, example: "octo" }),
      name: z.string().openapi({ param: { name: "name", in: "path" }, example: "game" }),
      number: z.coerce
        .number()
        .int()
        .min(1)
        .openapi({ param: { name: "number", in: "path" }, example: 12 }),
    }),
  },
  responses: {
    200: {
      description: "The pull request",
      content: { "application/json": { schema: PullRequestSchema } },
    },
    400: {
      description: "The number is not a whole number from 1 (validation_failed)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    404: {
      description: "Ashlog has no such pull request",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function pullRequestRoutes(db: Database) {
  return newRouter().openapi(getRoute, (c) => {
    const { owner, name, number } = c.req.valid("param");
    return c.json(getPullRequest(db, `${owner}/${name}`, number), 200);
  });
}
