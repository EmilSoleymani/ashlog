import {
  InFlightGroupSchema as CoreInFlightGroupSchema,
  InFlightIssueSchema as CoreInFlightIssueSchema,
  InFlightPullRequestSchema as CoreInFlightPullRequestSchema,
  PullRequestsInFlightSchema as CorePullRequestsInFlightSchema,
  type Database,
  getPullRequestsInFlight,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { newRouter } from "../errors.ts";

const InFlightIssueSchema = CoreInFlightIssueSchema.extend({}).openapi("InFlightIssue");
const InFlightPullRequestSchema = CoreInFlightPullRequestSchema.extend({
  issues: z.array(InFlightIssueSchema),
}).openapi("InFlightPullRequest");
const InFlightGroupSchema = CoreInFlightGroupSchema.extend({
  pullRequests: z.array(InFlightPullRequestSchema),
}).openapi("InFlightGroup");
const PullRequestsInFlightSchema = CorePullRequestsInFlightSchema.extend({
  groups: z.array(InFlightGroupSchema).openapi({
    description:
      "One group per agent by name, then the group of pull requests no run names an agent for " +
      "(agent null). Only pull requests linked to an issue are grouped",
  }),
  unlinked: z.array(InFlightPullRequestSchema).openapi({
    description:
      "Open pull requests linked to no issue. Link one with POST /issues/{ref}/pull-requests, " +
      "and it moves into its agent's group",
  }),
}).openapi("PullRequestsInFlight");

const inFlightRoute = createRoute({
  method: "get",
  path: "/pull-requests/in-flight",
  summary: "PRs in flight: every open pull request on watched repos, grouped by agent",
  description:
    "Open and draft pull requests of every repo any board watches, as the poller last saw them. " +
    "The agent behind one comes from the run that handed it back or linked it, else from its " +
    "Ashlog-Run trailer; with neither, it is in the group with no agent and only its GitHub " +
    "author is known. Pull requests tied to no issue are listed apart, whatever their agent.",
  responses: {
    200: {
      description: "The open pull requests",
      content: { "application/json": { schema: PullRequestsInFlightSchema } },
    },
  },
});

export function prsInFlightRoutes(db: Database) {
  return newRouter().openapi(inFlightRoute, (c) => c.json(getPullRequestsInFlight(db), 200));
}
