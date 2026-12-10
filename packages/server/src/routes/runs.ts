import {
  ClaimNextResultSchema as CoreClaimNextResultSchema,
  ClaimNextSchema as CoreClaimNextSchema,
  RunSchema as CoreRunSchema,
  StartRunSchema as CoreStartRunSchema,
  claimNext,
  type Database,
  endRun,
  heartbeat,
  startRun,
} from "@ashlog/core";
import { createRoute, type z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

const RunSchema = CoreRunSchema.extend({}).openapi("Run");
const StartRunSchema = CoreStartRunSchema.extend({}).openapi("StartRun");
const ClaimNextSchema = CoreClaimNextSchema.extend({}).openapi("ClaimNext");
const ClaimNextResultSchema = CoreClaimNextResultSchema.extend({}).openapi("ClaimNextResult");

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);
const CARRY =
  "Every later call of an agent token must carry the run id, in the `Ashlog-Run` header " +
  "or the `run_id` query argument; each such call is a heartbeat.";

const startRunRoute = createRoute({
  method: "post",
  path: "/runs",
  summary: "Start a run of the calling agent",
  description: `The only call an agent token makes without a run. ${CARRY}`,
  request: {
    body: { required: true, content: { "application/json": { schema: StartRunSchema } } },
  },
  responses: {
    201: json(RunSchema, "The new run, with its server-made id"),
    400: error("Bad harness, host, session link or model (validation_failed)"),
    403: error("Not an agent token (agent_only)"),
  },
});

const heartbeatRoute = createRoute({
  method: "post",
  path: "/runs/heartbeat",
  summary: "Say the run the call carries is still alive",
  description: CARRY,
  responses: {
    200: json(RunSchema, "The run, with its new last heartbeat"),
    403: error("Not an agent token (agent_only), or no live run of this agent (run_required)"),
  },
});

const endRunRoute = createRoute({
  method: "post",
  path: "/runs/end",
  summary: "End the run the call carries",
  description: "Later calls carrying the run fail with run_required.",
  responses: {
    200: json(RunSchema, "The ended run"),
    403: error("Not an agent token (agent_only), or no live run of this agent (run_required)"),
  },
});

const claimNextRoute = createRoute({
  method: "post",
  path: "/runs/claim-next",
  summary: "Claim the next pickable issue for the run the call carries",
  description:
    "In one step: picks the highest-ranked pickable issue on the named boards (only the " +
    "named model tiers when given, higher tier first, never falling back), claims it for " +
    "the run and moves it to In progress. Returns the comments made since its last done " +
    "hand-back, marked new. A run holds one claim at a time.",
  request: {
    body: { required: true, content: { "application/json": { schema: ClaimNextSchema } } },
  },
  responses: {
    200: json(ClaimNextResultSchema, "code claimed with the issue, or nothing_pickable with none"),
    400: error("Bad boards or model tiers (validation_failed)"),
    403: error("Not an agent token (agent_only), or no live run of this agent (run_required)"),
    404: error("A named board does not exist (not_found)"),
    409: error("The run already holds a claim (run_holds_claim)"),
  },
});

export function runRoutes(db: Database) {
  return newRouter()
    .openapi(startRunRoute, (c) => c.json(startRun(db, c.get("actor"), c.req.valid("json")), 201))
    .openapi(heartbeatRoute, (c) => c.json(heartbeat(db, c.get("actor")), 200))
    .openapi(endRunRoute, (c) => c.json(endRun(db, c.get("actor")), 200))
    .openapi(claimNextRoute, (c) =>
      c.json(claimNext(db, c.get("actor"), c.req.valid("json")), 200),
    );
}
