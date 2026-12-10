import {
  CreateLabelSchema as CoreCreateLabelSchema,
  LabelRefSchema as CoreLabelRefSchema,
  LabelSchema as CoreLabelSchema,
  UpdateLabelSchema as CoreUpdateLabelSchema,
  createLabel,
  type Database,
  LABEL_COLORS,
  labelIssue,
  listLabels,
  unlabelIssue,
  updateLabel,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { IssueSchema } from "./issues.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const LabelSchema = CoreLabelSchema.extend({
  archivedAt: CoreLabelSchema.shape.archivedAt.clone().openapi({
    description: "When it was archived; archived labels stay on issues but cannot be attached",
  }),
}).openapi("Label");

const CreateLabelSchema = CoreCreateLabelSchema.extend({
  name: CoreCreateLabelSchema.shape.name
    .clone()
    .openapi({ description: "Unique on the board, ignoring case", example: "bug" }),
  color: CoreCreateLabelSchema.shape.color.clone().openapi({
    description:
      "A colour name from GET /label-colors (any case) or a hex code like #d9480f; a random named colour when left out",
    example: "teal",
  }),
}).openapi("CreateLabel");

const UpdateLabelSchema = CoreUpdateLabelSchema.extend({
  color: CoreUpdateLabelSchema.shape.color
    .clone()
    .openapi({ description: "A colour name from GET /label-colors or a hex code" }),
  archived: CoreUpdateLabelSchema.shape.archived
    .clone()
    .openapi({ description: "true archives the label, false restores it" }),
}).openapi("UpdateLabel");

const LabelRefSchema = CoreLabelRefSchema.extend({
  label: CoreLabelRefSchema.shape.label
    .clone()
    .openapi({ description: "A label name on the issue's board (any case) or a label id" }),
}).openapi("LabelRef");

const KeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
});
const LabelParams = KeyParam.extend({
  id: z.coerce
    .number()
    .int()
    .openapi({ param: { name: "id", in: "path" }, example: 3 }),
});
const IssueRefParam = z.object({
  ref: z.string().openapi({
    param: { name: "ref", in: "path" },
    description: "An issue key (case-insensitive) or id",
    example: "ASH-42",
  }),
});
const IssueLabelParams = IssueRefParam.extend({
  label: z.string().openapi({
    param: { name: "label", in: "path" },
    description: "A label name (any case) or id",
    example: "bug",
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

const LabelColorSchema = z
  .object({
    name: z.string().openapi({ example: "teal" }),
    hex: z.string().openapi({ example: "#1098ad" }),
  })
  .openapi("LabelColor");

const listLabelColorsRoute = createRoute({
  method: "get",
  path: "/label-colors",
  summary: "List the named label colours (new labels get one at random)",
  responses: {
    200: json(z.object({ colors: z.array(LabelColorSchema) }), "The 20 named colours"),
  },
});

const listLabelsRoute = createRoute({
  method: "get",
  path: "/boards/{key}/labels",
  summary: "List a board's labels by name, archived ones included",
  request: { params: KeyParam },
  responses: {
    200: json(z.object({ labels: z.array(LabelSchema) }), "The board's labels"),
    404: error("No board has this key"),
  },
});

const createLabelRoute = createRoute({
  method: "post",
  path: "/boards/{key}/labels",
  summary: "Create a label",
  request: { params: KeyParam, body: body(CreateLabelSchema) },
  responses: {
    201: json(LabelSchema, "The new label"),
    400: error("Invalid name or colour (validation_failed)"),
    404: error("No board has this key"),
    409: error("The board already has a label with this name (label_name_taken)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const updateLabelRoute = createRoute({
  method: "patch",
  path: "/boards/{key}/labels/{id}",
  summary: "Rename, recolour, archive or restore a label",
  request: { params: LabelParams, body: body(UpdateLabelSchema) },
  responses: {
    200: json(LabelSchema, "The updated label"),
    400: error("Invalid name or colour (validation_failed)"),
    404: error("No such board, or no such label on it"),
    409: error("The board already has a label with this name (label_name_taken)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const labelIssueRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/labels",
  summary: "Attach a label to an issue (attaching it again changes nothing)",
  request: { params: IssueRefParam, body: body(LabelRefSchema) },
  responses: {
    200: json(IssueSchema, "The issue with its labels"),
    400: error("The label belongs to another board (label_other_board)"),
    404: error("No such issue, or no such label on its board"),
    409: error("The label is archived (label_archived)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const unlabelIssueRoute = createRoute({
  method: "delete",
  path: "/issues/{ref}/labels/{label}",
  summary: "Detach a label from an issue (detaching an absent label changes nothing)",
  request: { params: IssueLabelParams },
  responses: {
    200: json(IssueSchema, "The issue with its labels"),
    400: error("The label belongs to another board (label_other_board)"),
    404: error("No such issue, or no such label on its board"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

export function labelRoutes(db: Database) {
  const colors = Object.entries(LABEL_COLORS).map(([name, hex]) => ({ name, hex }));
  return newRouter()
    .openapi(listLabelColorsRoute, (c) => c.json({ colors }, 200))
    .openapi(listLabelsRoute, (c) =>
      c.json({ labels: listLabels(db, c.req.valid("param").key) }, 200),
    )
    .openapi(createLabelRoute, (c) =>
      c.json(createLabel(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 201),
    )
    .openapi(updateLabelRoute, (c) => {
      const { key, id } = c.req.valid("param");
      return c.json(updateLabel(db, c.get("actor"), key, id, c.req.valid("json")), 200);
    })
    .openapi(labelIssueRoute, (c) =>
      c.json(labelIssue(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    )
    .openapi(unlabelIssueRoute, (c) => {
      const { ref, label } = c.req.valid("param");
      return c.json(unlabelIssue(db, c.get("actor"), ref, label), 200);
    });
}
