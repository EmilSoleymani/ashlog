import {
  addComment,
  AddCommentSchema as CoreAddCommentSchema,
  CommentSchema as CoreCommentSchema,
  EditCommentSchema as CoreEditCommentSchema,
  type Database,
  editComment,
  listComments,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { ActorSchema } from "./activity.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
export const CommentSchema = CoreCommentSchema.extend({
  issueKey: CoreCommentSchema.shape.issueKey.clone().openapi({ example: "ASH-42" }),
  body: CoreCommentSchema.shape.body.clone().openapi({ description: "Markdown" }),
  actor: ActorSchema,
  editedAt: CoreCommentSchema.shape.editedAt
    .clone()
    .openapi({ description: "When the author last edited it; null if never" }),
}).openapi("Comment");

const bodyField = CoreAddCommentSchema.shape.body.clone().openapi({
  description: "Markdown, 1-65536 characters, not only whitespace",
  example: "Repro steps are in the description.",
});
export const AddCommentSchema = CoreAddCommentSchema.extend({ body: bodyField }).openapi(
  "AddComment",
);
const EditCommentSchema = CoreEditCommentSchema.extend({ body: bodyField }).openapi("EditComment");

const CommentPageSchema = z
  .object({
    comments: z.array(CommentSchema).openapi({ description: "Up to 25 comments, oldest first" }),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Pass as `cursor` for the next page; null on the last page" }),
  })
  .openapi("CommentPage");

const IssueRefParam = z.object({
  ref: z.string().openapi({
    param: { name: "ref", in: "path" },
    description: "An issue key (case-insensitive) or id",
    example: "ASH-42",
  }),
});
const CommentParams = IssueRefParam.extend({
  id: z.coerce
    .number()
    .int()
    .openapi({ param: { name: "id", in: "path" }, example: 7 }),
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

const listCommentsRoute = createRoute({
  method: "get",
  path: "/issues/{ref}/comments",
  summary: "List an issue's comments, oldest first",
  request: {
    params: IssueRefParam,
    query: z.object({
      cursor: z
        .string()
        .optional()
        .openapi({
          param: { name: "cursor", in: "query" },
          description: "nextCursor of the last page",
        }),
    }),
  },
  responses: {
    200: json(CommentPageSchema, "A page of the issue's comments"),
    400: error("The cursor is not one this API gave out (validation_failed)"),
    404: error("No issue has this key or id"),
  },
});

const addCommentRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/comments",
  summary: "Add a comment to an issue",
  request: { params: IssueRefParam, body: body(AddCommentSchema) },
  responses: {
    201: json(CommentSchema, "The new comment"),
    400: error("Empty or too long body (validation_failed)"),
    404: error("No issue has this key or id"),
  },
});

const editCommentRoute = createRoute({
  method: "patch",
  path: "/issues/{ref}/comments/{id}",
  summary: "Edit your own comment",
  request: { params: CommentParams, body: body(EditCommentSchema) },
  responses: {
    200: json(CommentSchema, "The edited comment"),
    400: error("Empty or too long body (validation_failed)"),
    403: error("Someone else wrote the comment (comment_not_author)"),
    404: error("No such issue, or no such comment on it"),
  },
});

export function commentRoutes(db: Database) {
  return newRouter()
    .openapi(listCommentsRoute, (c) =>
      c.json(listComments(db, c.req.valid("param").ref, c.req.valid("query").cursor), 200),
    )
    .openapi(addCommentRoute, (c) =>
      c.json(addComment(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 201),
    )
    .openapi(editCommentRoute, (c) => {
      const { ref, id } = c.req.valid("param");
      return c.json(editComment(db, c.get("actor"), ref, id, c.req.valid("json")), 200);
    });
}
