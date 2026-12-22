import {
  addGitHubConnection,
  AddGitHubConnectionSchema as CoreAddSchema,
  GitHubConnectionSchema as CoreConnectionSchema,
  ConvertGitHubAppSchema as CoreConvertSchema,
  GitHubAppManifestSchema as CoreManifestSchema,
  ReplaceGitHubTokenSchema as CoreReplaceSchema,
  StartGitHubAppSchema as CoreStartSchema,
  GitHubWriteBackSchema as CoreWriteBackSchema,
  checkGitHubAppInstall,
  convertGitHubApp,
  type Database,
  type GitHubConnectionContext,
  listGitHubConnections,
  removeGitHubConnection,
  replaceGitHubConnectionToken,
  setGitHubWriteBack,
  startGitHubApp,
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
    description: "******** for a stored token, or the env: reference as saved; null for an App",
    example: "********",
  }),
  warnings: CoreConnectionSchema.shape.warnings.clone().openapi({
    description:
      "classic_token (danger: the red 'not recommended' banner), never_expires, " +
      "expires_soon (from 7 days before), expired, or not_installed (an App)",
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

const WriteBackSchema = CoreWriteBackSchema.clone().openapi("GitHubWriteBack", {
  description: "The toggles to change; at least one",
  example: { comments: true },
});

const writeBackRoute = createRoute({
  method: "patch",
  path: "/github/connections/{id}/write-back",
  summary: "Turn a GitHub connection's write-back on or off (people only)",
  description:
    "Off by default. comments: one back-link comment per linked issue on each open linked pull " +
    'request. statuses: an "Ashlog: ASH-42" commit status on each of its heads. The credential ' +
    "needs GitHub's write permission for them; a missing one shows as the feature's problem.",
  request: { params: IdParam, body: body(WriteBackSchema) },
  responses: {
    200: json(ConnectionSchema, "The connection with its toggles"),
    400: error("Invalid fields (validation_failed)"),
    403: error(PERSON_ONLY),
    404: error("No such connection"),
    502: error("GitHub could not be reached or failed (github_failed)"),
  },
});

const StartSchema = CoreStartSchema.extend({
  origin: CoreStartSchema.shape.origin.clone().openapi({
    description:
      "Where the person's browser reaches Ashlog's web UI; GitHub sends it back there. " +
      "Loopback and LAN addresses work.",
    example: "http://127.0.0.1:3000",
  }),
  organization: CoreStartSchema.shape.organization.clone().openapi({
    description: "Create the App in this organization; left out, in the person's own account",
    example: "my-studio",
  }),
}).openapi("StartGitHubApp");
const ManifestSchema = CoreManifestSchema.extend({}).openapi("GitHubAppManifest");
const ConvertSchema = CoreConvertSchema.extend({
  code: CoreConvertSchema.shape.code.clone().openapi({
    description: "The code GitHub added to the redirect back to Ashlog",
  }),
}).openapi("ConvertGitHubApp");
const StateParam = z.object({
  state: z.string().openapi({ param: { name: "state", in: "path" } }),
});
const APP_REFUSED =
  "A setup link that expired (an hour), was used or is unknown, or a code GitHub refused " +
  "(github_app_refused); no connection is made";

const startAppRoute = createRoute({
  method: "post",
  path: "/github/app-manifests",
  summary: "Start creating a GitHub App connection with the manifest flow (people only)",
  description:
    "Returns a read-only App manifest and where to post it: the browser posts it to GitHub " +
    "as the form field `manifest`, and GitHub sends it back to /settings/github-app with a " +
    "code and this state. Valid for an hour.",
  request: { body: body(StartSchema) },
  responses: {
    201: json(ManifestSchema, "The manifest, its state and GitHub's page to post it to"),
    400: error("Invalid fields (validation_failed)"),
    403: error(PERSON_ONLY),
  },
});

const convertAppRoute = createRoute({
  method: "post",
  path: "/github/app-manifests/{state}/conversion",
  summary: "Finish a GitHub App connection with the code GitHub gave back (people only)",
  description:
    "Trades the code for the App's id, private key and webhook secret; the key and secret " +
    "are sealed and never returned. The state works once.",
  request: { params: StateParam, body: body(ConvertSchema) },
  responses: {
    201: json(ConnectionSchema, "The new App connection, not installed yet"),
    400: error(APP_REFUSED),
    403: error(PERSON_ONLY),
    502: error("GitHub could not be reached or failed (github_failed)"),
  },
});

const checkInstallRoute = createRoute({
  method: "post",
  path: "/github/connections/{id}/check-install",
  summary: "Read where a GitHub App connection is installed and the repos it reaches (people only)",
  request: { params: IdParam },
  responses: {
    200: json(ConnectionSchema, "The connection with its install and repos"),
    400: error("A token connection, which has no install (github_app_refused)"),
    403: error(PERSON_ONLY),
    404: error("No such connection"),
    502: error("GitHub could not be reached or failed (github_failed)"),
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
    .openapi(writeBackRoute, async (c) => {
      const { id } = c.req.valid("param");
      return c.json(
        await setGitHubWriteBack(db, ctx, c.get("actor"), id, c.req.valid("json")),
        200,
      );
    })
    .openapi(startAppRoute, (c) =>
      c.json(startGitHubApp(db, ctx, c.get("actor"), c.req.valid("json")), 201),
    )
    .openapi(convertAppRoute, async (c) => {
      const { state } = c.req.valid("param");
      return c.json(
        await convertGitHubApp(db, ctx, c.get("actor"), state, c.req.valid("json")),
        201,
      );
    })
    .openapi(checkInstallRoute, async (c) =>
      c.json(await checkGitHubAppInstall(db, ctx, c.get("actor"), c.req.valid("param").id), 200),
    )
    .openapi(removeRoute, (c) => {
      removeGitHubConnection(db, c.get("actor"), c.req.valid("param").id);
      return c.body(null, 204);
    });
}
