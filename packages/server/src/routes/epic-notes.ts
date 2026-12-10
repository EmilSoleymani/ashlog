import {
  addEpicNote,
  AddEpicNoteSchema as CoreAddEpicNoteSchema,
  EditEpicNoteSchema as CoreEditEpicNoteSchema,
  EpicNoteSchema as CoreEpicNoteSchema,
  type Database,
  EPIC_NOTE_KINDS,
  editEpicNote,
  listEpicNotes,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
// A note is a union on `kind`: decision, risk, learning or update.
export const EpicNoteSchema = CoreEpicNoteSchema.clone().openapi("EpicNote", {
  description:
    "A Decision, Risk, Learning or Update on an epic, with its author, time and related issue keys",
});
export const AddEpicNoteSchema = CoreAddEpicNoteSchema.clone().openapi("AddEpicNote", {
  description: "An Update holds at most 250 words; relatedIssues are issue keys or ids",
});
const EditEpicNoteSchema = CoreEditEpicNoteSchema.clone().openapi("EditEpicNote", {
  description: "Any of the note's own fields, and relatedIssues to replace that list",
});

const EpicNotePageSchema = z
  .object({
    notes: z.array(EpicNoteSchema).openapi({ description: "Up to 25 notes, newest first" }),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Pass as `cursor` for the next page; null on the last page" }),
  })
  .openapi("EpicNotePage");

const EpicRefParam = z.object({
  ref: z.string().openapi({
    param: { name: "ref", in: "path" },
    description: "The epic's key (case-insensitive) or id",
    example: "ASH-1",
  }),
});
const NoteParams = EpicRefParam.extend({
  id: z.coerce
    .number()
    .int()
    .openapi({ param: { name: "id", in: "path" }, example: 3 }),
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

const listRoute = createRoute({
  method: "get",
  path: "/issues/{ref}/notes",
  summary: "List an epic's notes, newest first",
  request: {
    params: EpicRefParam,
    query: z.object({
      kind: z
        .enum(EPIC_NOTE_KINDS)
        .optional()
        .openapi({ param: { name: "kind", in: "query" }, description: "Only notes of this kind" }),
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
    200: json(EpicNotePageSchema, "A page of the epic's notes"),
    400: error("Unknown kind or cursor (validation_failed)"),
    404: error("No issue has this key or id"),
    409: error("The issue is not an epic (not_an_epic)"),
  },
});

const addRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/notes",
  summary: "Add a Decision, Risk, Learning or Update to an epic",
  request: { params: EpicRefParam, body: body(AddEpicNoteSchema) },
  responses: {
    201: json(EpicNoteSchema, "The new note"),
    400: error("Invalid fields (validation_failed), or an Update over 250 words (update_too_long)"),
    404: error("No such epic, or no such related issue"),
    409: error("The issue is not an epic (not_an_epic)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const editRoute = createRoute({
  method: "patch",
  path: "/issues/{ref}/notes/{id}",
  summary: "Edit an epic note's fields or related issues",
  request: { params: NoteParams, body: body(EditEpicNoteSchema) },
  responses: {
    200: json(EpicNoteSchema, "The edited note"),
    400: error("Invalid fields (validation_failed), or an Update over 250 words (update_too_long)"),
    404: error("No such epic, note on it, or related issue"),
    409: error("The issue is not an epic (not_an_epic)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

export function epicNoteRoutes(db: Database) {
  return newRouter()
    .openapi(listRoute, (c) =>
      c.json(listEpicNotes(db, c.req.valid("param").ref, c.req.valid("query")), 200),
    )
    .openapi(addRoute, (c) =>
      c.json(addEpicNote(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 201),
    )
    .openapi(editRoute, (c) => {
      const { ref, id } = c.req.valid("param");
      return c.json(editEpicNote(db, c.get("actor"), ref, id, c.req.valid("json")), 200);
    });
}
