import {
  CreateIssueSchema as CoreCreateIssueSchema,
  IssueSchema as CoreIssueSchema,
  UpdateIssueSchema as CoreUpdateIssueSchema,
  createIssue,
  type Database,
  getIssue,
  updateIssue,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const IssueSchema = CoreIssueSchema.extend({
  key: CoreIssueSchema.shape.key.clone().openapi({ description: "Issue key", example: "ASH-42" }),
  type: CoreIssueSchema.shape.type.clone().openapi({ description: "Ticket type" }),
  description: CoreIssueSchema.shape.description.clone().openapi({ description: "Markdown" }),
  columnId: CoreIssueSchema.shape.columnId
    .clone()
    .openapi({ description: "The column the issue sits in (its status)" }),
  version: CoreIssueSchema.shape.version
    .clone()
    .openapi({ description: "Goes up by one on every change; send it back as if_version" }),
}).openapi("Issue");

const CreateIssueSchema = CoreCreateIssueSchema.extend({
  description: CoreCreateIssueSchema.shape.description.clone().openapi({ description: "Markdown" }),
}).openapi("CreateIssue");

const UpdateIssueSchema = CoreUpdateIssueSchema.extend({
  if_version: CoreUpdateIssueSchema.shape.if_version.clone().openapi({
    description: "Apply only if the issue is still at this version; otherwise 409 conflict",
  }),
}).openapi("UpdateIssue");

const IssueConflictSchema = ErrorSchema.extend({
  current: IssueSchema.openapi({ description: "The issue as it is now" }),
}).openapi("IssueConflict");

const BoardKeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
});

const IssueRefParam = z.object({
  ref: z.string().openapi({
    param: { name: "ref", in: "path" },
    description: "An issue key (case-insensitive) or id",
    example: "ASH-42",
  }),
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

const createIssueRoute = createRoute({
  method: "post",
  path: "/boards/{key}/issues",
  summary: "Create an issue (Needs triage, in the board's first Todo column)",
  request: { params: BoardKeyParam, body: body(CreateIssueSchema) },
  responses: {
    201: json(IssueSchema, "The new issue"),
    400: error("Invalid title, description or ticket type (validation_failed)"),
    404: error("No board has this key"),
  },
});

const getIssueRoute = createRoute({
  method: "get",
  path: "/issues/{ref}",
  summary: "Get an issue by its key or id",
  request: { params: IssueRefParam },
  responses: {
    200: json(IssueSchema, "The issue"),
    404: error("No issue has this key or id"),
  },
});

const updateIssueRoute = createRoute({
  method: "patch",
  path: "/issues/{ref}",
  summary: "Change an issue's type, title or description",
  request: { params: IssueRefParam, body: body(UpdateIssueSchema) },
  responses: {
    200: json(IssueSchema, "The updated issue"),
    400: error("Invalid title, description or ticket type (validation_failed)"),
    404: error("No issue has this key or id"),
    409: json(IssueConflictSchema, "if_version does not match (conflict); `current` is the issue"),
  },
});

export function issueRoutes(db: Database) {
  return newRouter()
    .openapi(createIssueRoute, (c) =>
      c.json(createIssue(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 201),
    )
    .openapi(getIssueRoute, (c) => c.json(getIssue(db, c.req.valid("param").ref), 200))
    .openapi(updateIssueRoute, (c) =>
      c.json(updateIssue(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    );
}
