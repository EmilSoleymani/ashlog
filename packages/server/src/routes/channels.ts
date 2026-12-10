import {
  addChannel,
  type ChannelContext,
  AddChannelSchema as CoreAddChannelSchema,
  ChannelSchema as CoreChannelSchema,
  NotificationAttemptSchema as CoreNotificationAttemptSchema,
  TestSendResultSchema as CoreTestSendResultSchema,
  UpdateChannelSchema as CoreUpdateChannelSchema,
  type Database,
  listChannels,
  listNotificationAttempts,
  type Notifier,
  removeChannel,
  updateChannel,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

const SECRET_DOC =
  "The webhook URL (webhook, discord) or bot token (telegram), or env:ASHLOG_SECRET_<NAME> " +
  "to read it from that server variable. Never shown again after saving.";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const ChannelSchema = CoreChannelSchema.extend({
  secret: CoreChannelSchema.shape.secret.clone().openapi({
    description: "******** for a stored secret, or the env: reference as saved",
    example: "********",
  }),
  chatId: CoreChannelSchema.shape.chatId
    .clone()
    .openapi({ description: "The Telegram chat; null for the other kinds" }),
  signingSecret: CoreChannelSchema.shape.signingSecret.clone().openapi({
    description:
      "Generic webhooks: the HMAC-SHA256 key for the Ashlog-Signature header " +
      "(sha256=<hex of HMAC(key, '<Ashlog-Timestamp>.<body>')>). Only in the response " +
      "that makes it: adding the channel or rotateSigningSecret.",
  }),
}).openapi("NotificationChannel");

const NotificationAttemptSchema = CoreNotificationAttemptSchema.extend({}).openapi(
  "NotificationAttempt",
);
const TestSendResultSchema = CoreTestSendResultSchema.extend({}).openapi("TestSendResult");

const AddChannelSchema = CoreAddChannelSchema.extend({
  secret: CoreAddChannelSchema.shape.secret
    .clone()
    .openapi({ description: SECRET_DOC, example: "https://discord.com/api/webhooks/1/abc" }),
  chatId: CoreAddChannelSchema.shape.chatId.clone().openapi({
    description: "Telegram only, and required there: a numeric chat id or @channelname",
  }),
}).openapi("AddNotificationChannel");

const UpdateChannelSchema = CoreUpdateChannelSchema.extend({
  secret: CoreUpdateChannelSchema.shape.secret
    .clone()
    .openapi({ description: `Replaces the secret. ${SECRET_DOC}` }),
  rotateSigningSecret: CoreUpdateChannelSchema.shape.rotateSigningSecret.clone().openapi({
    description: "Generic webhooks: true replaces the signing secret; the response shows it once",
  }),
}).openapi("UpdateNotificationChannel");

const KeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
});
const ChannelParams = KeyParam.extend({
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
const SECRET_ERRORS =
  "Invalid fields, secret or chat id (validation_failed), an env: name not starting with " +
  "ASHLOG_SECRET_ (secret_env_invalid) or not set (secret_env_missing), or a destination that " +
  "is not https (destination_not_https), does not resolve (destination_unresolvable) or is " +
  "private and the board does not allow it (destination_private)";

const listChannelsRoute = createRoute({
  method: "get",
  path: "/boards/{key}/channels",
  summary: "List a board's notification channels, secrets masked (people only)",
  request: { params: KeyParam },
  responses: {
    200: json(z.object({ channels: z.array(ChannelSchema) }), "Oldest first"),
    403: error("Agent tokens cannot see channels (person_only)"),
    404: error("No board has this key"),
  },
});

const addChannelRoute = createRoute({
  method: "post",
  path: "/boards/{key}/channels",
  summary: "Add a notification channel (people only)",
  request: { params: KeyParam, body: body(AddChannelSchema) },
  responses: {
    201: json(ChannelSchema, "The new channel, its secret masked"),
    400: error(SECRET_ERRORS),
    403: error("Agent tokens cannot set up channels (person_only)"),
    404: error("No board has this key"),
  },
});

const updateChannelRoute = createRoute({
  method: "patch",
  path: "/boards/{key}/channels/{id}",
  summary: "Rename a channel, change its events or chat, or replace its secret (people only)",
  request: { params: ChannelParams, body: body(UpdateChannelSchema) },
  responses: {
    200: json(ChannelSchema, "The updated channel, its secret masked"),
    400: error(SECRET_ERRORS),
    403: error("Agent tokens cannot set up channels (person_only)"),
    404: error("No such board, or no such channel on it"),
  },
});

const testChannelRoute = createRoute({
  method: "post",
  path: "/boards/{key}/channels/{id}/test",
  summary: "Send a test message to a channel and report the result (people only)",
  description: "One attempt, no retries, logged with the channel's attempts.",
  request: { params: ChannelParams },
  responses: {
    200: json(TestSendResultSchema, "Whether the receiver took it; a failure is reported here"),
    403: error("Agent tokens cannot use channels (person_only)"),
    404: error("No such board, or no such channel on it"),
  },
});

const listAttemptsRoute = createRoute({
  method: "get",
  path: "/boards/{key}/channels/{id}/attempts",
  summary: "A channel's last 50 delivery attempts, newest first (people only)",
  request: { params: ChannelParams },
  responses: {
    200: json(z.object({ attempts: z.array(NotificationAttemptSchema) }), "Newest first"),
    403: error("Agent tokens cannot see channels (person_only)"),
    404: error("No such board, or no such channel on it"),
  },
});

const removeChannelRoute = createRoute({
  method: "delete",
  path: "/boards/{key}/channels/{id}",
  summary: "Remove a notification channel and its secret (people only)",
  request: { params: ChannelParams },
  responses: {
    204: { description: "The channel is removed" },
    403: error("Agent tokens cannot set up channels (person_only)"),
    404: error("No such board, or no such channel on it"),
  },
});

export function channelRoutes(db: Database, ctx: ChannelContext, notifier: Notifier) {
  return newRouter()
    .openapi(testChannelRoute, async (c) => {
      const { key, id } = c.req.valid("param");
      return c.json(await notifier.test(c.get("actor"), key, id), 200);
    })
    .openapi(listAttemptsRoute, (c) => {
      const { key, id } = c.req.valid("param");
      return c.json({ attempts: listNotificationAttempts(db, c.get("actor"), key, id) }, 200);
    })
    .openapi(listChannelsRoute, (c) =>
      c.json({ channels: listChannels(db, c.get("actor"), c.req.valid("param").key) }, 200),
    )
    .openapi(addChannelRoute, async (c) => {
      const channel = await addChannel(
        db,
        ctx,
        c.get("actor"),
        c.req.valid("param").key,
        c.req.valid("json"),
      );
      return c.json(channel, 201);
    })
    .openapi(updateChannelRoute, async (c) => {
      const { key, id } = c.req.valid("param");
      return c.json(
        await updateChannel(db, ctx, c.get("actor"), key, id, c.req.valid("json")),
        200,
      );
    })
    .openapi(removeChannelRoute, (c) => {
      const { key, id } = c.req.valid("param");
      removeChannel(db, c.get("actor"), key, id);
      return c.body(null, 204);
    });
}
