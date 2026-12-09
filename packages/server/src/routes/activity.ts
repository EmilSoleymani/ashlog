import {
  ActivitySchema as CoreActivitySchema,
  type Database,
  listBoardActivity,
  listIssueActivity,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
// Activity is append-only, so these are the only activity routes.
export const ActorSchema = CoreActivitySchema.shape.actor
  .clone()
  .openapi("Actor", { description: "Whoever made the change" });

const ActivitySchema = CoreActivitySchema.extend({
  action: CoreActivitySchema.shape.action.clone().openapi({ example: "issue.updated" }),
  issueKey: CoreActivitySchema.shape.issueKey
    .clone()
    .openapi({ description: "The issue changed, if any, by its current key" }),
  columnId: CoreActivitySchema.shape.columnId
    .clone()
    .openapi({ description: "The column changed, if any" }),
  labelId: CoreActivitySchema.shape.labelId
    .clone()
    .openapi({ description: "The label changed, or attached or detached, if any" }),
  commentId: CoreActivitySchema.shape.commentId
    .clone()
    .openapi({ description: "The comment added or edited, if any" }),
  noteId: CoreActivitySchema.shape.noteId
    .clone()
    .openapi({ description: "The epic note added or edited, if any" }),
  channelId: CoreActivitySchema.shape.channelId
    .clone()
    .openapi({ description: "The notification channel added, updated or removed, if any" }),
  changes: CoreActivitySchema.shape.changes.clone().openapi({
    description: "Each changed field with its value before and after (null when absent)",
    example: { title: { from: "Old", to: "New" } },
  }),
  actor: ActorSchema,
}).openapi("Activity");

const ActivityPageSchema = z
  .object({
    activity: z.array(ActivitySchema).openapi({ description: "Up to 25 entries, newest first" }),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Pass as `cursor` for the next page; null on the last page" }),
  })
  .openapi("ActivityPage");

const CursorQuery = z.object({
  cursor: z
    .string()
    .optional()
    .openapi({
      param: { name: "cursor", in: "query" },
      description: "nextCursor of the last page",
    }),
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);

const issueActivityRoute = createRoute({
  method: "get",
  path: "/issues/{ref}/activity",
  summary: "List an issue's activity, newest first",
  request: {
    params: z.object({
      ref: z.string().openapi({
        param: { name: "ref", in: "path" },
        description: "An issue key (case-insensitive) or id",
        example: "ASH-42",
      }),
    }),
    query: CursorQuery,
  },
  responses: {
    200: json(ActivityPageSchema, "A page of the issue's activity"),
    400: error("The cursor is not one this API gave out (validation_failed)"),
    404: error("No issue has this key or id"),
  },
});

const boardActivityRoute = createRoute({
  method: "get",
  path: "/boards/{key}/activity",
  summary: "List the activity on a board, its columns and its issues, newest first",
  request: {
    params: z.object({
      key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
    }),
    query: CursorQuery,
  },
  responses: {
    200: json(ActivityPageSchema, "A page of the board's activity"),
    400: error("The cursor is not one this API gave out (validation_failed)"),
    404: error("No board has this key"),
  },
});

export function activityRoutes(db: Database) {
  return newRouter()
    .openapi(issueActivityRoute, (c) =>
      c.json(listIssueActivity(db, c.req.valid("param").ref, c.req.valid("query").cursor), 200),
    )
    .openapi(boardActivityRoute, (c) =>
      c.json(listBoardActivity(db, c.req.valid("param").key, c.req.valid("query").cursor), 200),
    );
}
