import {
  RosterEntrySchema as CoreRosterEntrySchema,
  RosterIssueSchema as CoreRosterIssueSchema,
  RosterSchema as CoreRosterSchema,
  type Database,
  getRoster,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { newRouter } from "../errors.ts";

const RosterIssueSchema = CoreRosterIssueSchema.extend({}).openapi("RosterIssue");
const RosterEntrySchema = CoreRosterEntrySchema.extend({
  state: CoreRosterEntrySchema.shape.state.clone().openapi({
    description:
      "working: a live run holding an issue; idle: a live run holding nothing; stale and " +
      "dead: quiet past the stale or dead time of the held issue's board (the defaults when " +
      "it holds none), or ended by the sweep as dead. Null when the agent has no live run: " +
      "it never started one, or its last run ended itself",
  }),
  heldIssue: RosterIssueSchema.nullable(),
}).openapi("RosterEntry");
const RosterSchema = CoreRosterSchema.extend({
  agents: z.array(RosterEntrySchema).openapi({
    description:
      "One entry per live run, by agent name then run id; an agent with no live run gets " +
      "one entry with its latest run, or none",
  }),
}).openapi("Roster");

const rosterRoute = createRoute({
  method: "get",
  path: "/roster",
  summary: "The roster: every agent with its live runs, their states and the issues they hold",
  description:
    "An agent may run several runs at once, so each live run gets its own entry; an agent " +
    "with none shows its latest run. Each run shows its harness, host, reported model and " +
    "last heartbeat; " +
    "the held issue shows its effective model tier beside it. States are worked out when " +
    "read, so they never wait for the next sweep.",
  responses: {
    200: {
      description: "Every agent",
      content: { "application/json": { schema: RosterSchema } },
    },
  },
});

export function rosterRoutes(db: Database) {
  return newRouter().openapi(rosterRoute, (c) => c.json(getRoster(db), 200));
}
