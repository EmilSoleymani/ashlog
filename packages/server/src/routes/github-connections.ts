import {
  addGitHubConnection,
  AddGitHubConnectionSchema as CoreAddSchema,
  GitHubConnectionSchema as CoreConnectionSchema,
  ReplaceGitHubTokenSchema as CoreReplaceSchema,
  type Database,
  type GitHubConnectionContext,
  listGitHubConnections,
  removeGitHubConnection,
  replaceGitHubConnectionToken,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

const TOKEN_DOC =
  "A GitHub personal access token: fine-grained (github_pat_..., read-only and with an " +
  "expiry) or classic (ghp_..., not recommended), or env:ASHLOG_SECRET_<NAME> to read it " +
  "from that server variable. Never shown again after saving.";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const ConnectionSchema = CoreConnectionSchema.extend({
  token: CoreConnectionSchema.shape.token.clone().openapi({
    description: "******** for a stored token, or the env: reference as saved",
    example: "********",
  }),
  warnings: CoreConnectionSchema.shape.warnings.clone().openapi({
    description:
      "classic_token (danger: the red 'not recommended' banner), never_expires, " +
      "expires_soon (from 7 days before) or expired",
  }),
}).openapi("GitHubConnection");

const tokenField = (schema: typeof CoreAddSchema.shape.token, prefix = "") =>
  schema.clone().openapi({ description: `${prefix}${TOKEN_DOC}`, example: "github_pat_11A..." });
const AddSchema = CoreAddSchema.extend({
  token: tokenField(CoreAddSchema.shape.token),
}).openapi("AddGitHubConnection");
const ReplaceSchema = CoreReplaceSchema.extend({
  token: tokenField(CoreReplaceSchema.shape.token, "Replaces the token. "),
}).openapi("ReplaceGitHubToken");

const IdParam = z.object({
  id: z.coerce
    .number()
    .int()
    .openapi({ param: { name: "id", in: "path" }, example: 1 }),
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});
const TOKEN_ERRORS =
  "Invalid fields (validation_failed); a token GitHub refuses, that is not a personal access " +
  "token, or a fine-grained one that can write or never expires (github_token_refused); an " +
  "env: name not starting with ASHLOG_SECRET_ (secret_env_invalid) or not set (secret_env_missing)";
const PERSON_ONLY = "Agent tokens cannot see or set up GitHub connections (person_only)";

const listRoute = createRoute({
  method: "get",
  path: "/github/connections",
  summary: "List GitHub connections, tokens masked (people only)",
  responses: {
    200: json(z.object({ connections: z.array(ConnectionSchema) }), "Oldest first"),
    403: error(PERSON_ONLY),
  },
});

const addRoute = createRoute({
  method: "post",
  path: "/github/connections",
  summary: "Add a GitHub connection with a personal access token (people only)",
  description: "Asks GitHub whose token it is, its expiry and the repos it reaches.",
  request: { body: body(AddSchema) },
  responses: {
    201: json(ConnectionSchema, "The new connection, its token masked"),
    400: error(TOKEN_ERRORS),
    403: error(PERSON_ONLY),
    502: error("GitHub could not be reached or failed (github_failed)"),
  },
});

const replaceRoute = createRoute({
  method: "patch",
  path: "/github/connections/{id}",
  summary: "Replace a GitHub connection's token (people only)",
  request: { params: IdParam, body: body(ReplaceSchema) },
  responses: {
    200: json(ConnectionSchema, "The connection with what GitHub says about the new token"),
    400: error(TOKEN_ERRORS),
    403: error(PERSON_ONLY),
    404: error("No such connection"),
    502: error("GitHub could not be reached or failed (github_failed)"),
  },
});

const removeRoute = createRoute({
  method: "delete",
  path: "/github/connections/{id}",
  summary: "Remove a GitHub connection and its token; links are kept (people only)",
  request: { params: IdParam },
  responses: {
    204: { description: "The connection is removed" },
    403: error(PERSON_ONLY),
    404: error("No such connection"),
  },
});

export function githubConnectionRoutes(db: Database, ctx: GitHubConnectionContext) {
  return newRouter()
    .openapi(listRoute, (c) =>
      c.json({ connections: listGitHubConnections(db, c.get("actor")) }, 200),
    )
    .openapi(addRoute, async (c) =>
      c.json(await addGitHubConnection(db, ctx, c.get("actor"), c.req.valid("json")), 201),
    )
    .openapi(replaceRoute, async (c) => {
      const { id } = c.req.valid("param");
      return c.json(
        await replaceGitHubConnectionToken(db, ctx, c.get("actor"), id, c.req.valid("json")),
        200,
      );
    })
    .openapi(removeRoute, (c) => {
      removeGitHubConnection(db, c.get("actor"), c.req.valid("param").id);
      return c.body(null, 204);
    });
}
