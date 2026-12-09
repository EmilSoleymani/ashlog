import {
  RunSchema as CoreRunSchema,
  StartRunSchema as CoreStartRunSchema,
  type Database,
  endRun,
  heartbeat,
  startRun,
} from "@ashlog/core";
import { createRoute, type z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

const RunSchema = CoreRunSchema.extend({}).openapi("Run");
const StartRunSchema = CoreStartRunSchema.extend({}).openapi("StartRun");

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

export function runRoutes(db: Database) {
  return newRouter()
    .openapi(startRunRoute, (c) => c.json(startRun(db, c.get("actor"), c.req.valid("json")), 201))
    .openapi(heartbeatRoute, (c) => c.json(heartbeat(db, c.get("actor")), 200))
    .openapi(endRunRoute, (c) => c.json(endRun(db, c.get("actor")), 200));
}
