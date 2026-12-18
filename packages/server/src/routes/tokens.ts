import {
  CreatedTokenSchema as CoreCreatedTokenSchema,
  CreateTokenSchema as CoreCreateTokenSchema,
  SetupTokenSchema as CoreSetupTokenSchema,
  TokenSchema as CoreTokenSchema,
  createToken,
  type Database,
  exchangeSetupCode,
  listTokens,
  revokeToken,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; `.openapi()` names them in openapi.json.
const TokenSchema = CoreTokenSchema.extend({
  warnings: CoreTokenSchema.shape.warnings.clone().openapi({
    description: "never_expires: shown in red; expires_soon: under 7 days left",
  }),
}).openapi("Token");
const CreatedTokenSchema = CoreCreatedTokenSchema.extend({
  secret: CoreCreatedTokenSchema.shape.secret
    .clone()
    .openapi({ description: "The token itself. Shown only in this response; store it now." }),
}).openapi("CreatedToken");
const CreateTokenSchema = CoreCreateTokenSchema.clone().openapi("CreateToken", {
  description:
    "expiresInDays defaults to 90, at most 365; null means never (carries never_expires)",
});
const SetupTokenSchema = CoreSetupTokenSchema.extend({}).openapi("SetupToken");

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});

const listTokensRoute = createRoute({
  method: "get",
  path: "/tokens",
  summary: "List your API tokens that are not revoked",
  responses: { 200: json(z.object({ tokens: z.array(TokenSchema) }), "Oldest first") },
});

const createTokenRoute = createRoute({
  method: "post",
  path: "/tokens",
  summary: "Make a person or agent token",
  request: { body: body(CreateTokenSchema) },
  responses: {
    201: json(CreatedTokenSchema, "The new token, with its secret shown once"),
    400: error("Bad name, agent name or expiry (validation_failed)"),
  },
});

const revokeTokenRoute = createRoute({
  method: "post",
  path: "/tokens/{id}/revoke",
  summary: "Revoke a token; the next request carrying it fails",
  description:
    "Your last full-access person token (not read-only, not expired) cannot be revoked: " +
    "make another person token first. Its `lastPersonToken` is true in GET /tokens.",
  request: {
    params: z.object({
      id: z.coerce
        .number()
        .int()
        .openapi({ param: { name: "id", in: "path" }, example: 3 }),
    }),
  },
  responses: {
    204: { description: "The token is revoked" },
    404: error("No such token, or it is already revoked"),
    409: error("It is your last full-access person token; make another first (last_person_token)"),
  },
});

const setupTokenRoute = createRoute({
  method: "post",
  path: "/setup/token",
  summary: "Trade the one-time setup code for the first person token",
  security: [],
  description:
    "The server prints a setup code on start while no person token exists. It works once.",
  request: { body: body(SetupTokenSchema) },
  responses: {
    201: json(CreatedTokenSchema, "The first person token, with its secret shown once"),
    401: error("Wrong or used code, or a person token already exists (unauthorized)"),
  },
});

export function tokenRoutes(db: Database) {
  return newRouter()
    .openapi(listTokensRoute, (c) => c.json({ tokens: listTokens(db, c.get("actor")) }, 200))
    .openapi(createTokenRoute, (c) =>
      c.json(createToken(db, c.get("actor"), c.req.valid("json")), 201),
    )
    .openapi(revokeTokenRoute, (c) => {
      revokeToken(db, c.get("actor"), c.req.valid("param").id);
      return c.body(null, 204);
    })
    .openapi(setupTokenRoute, (c) => c.json(exchangeSetupCode(db, c.req.valid("json")), 201));
}
