import {
  addColumn,
  archiveBoard,
  AddColumnSchema as CoreAddColumnSchema,
  BoardSchema as CoreBoardSchema,
  ColumnSchema as CoreColumnSchema,
  CreateBoardSchema as CoreCreateBoardSchema,
  UpdateBoardSchema as CoreUpdateBoardSchema,
  UpdateColumnSchema as CoreUpdateColumnSchema,
  createBoard,
  type Database,
  getBoard,
  listBoards,
  listColumns,
  removeColumn,
  restoreBoard,
  updateBoard,
  updateColumn,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Request and response shapes come from the core's Drizzle-made schemas; the
// routes only add OpenAPI names and examples. The core builds its schemas before
// @hono/zod-openapi adds `.openapi()` to Zod, so each one is cloned first to pick
// up that method.
const ColumnSchema = CoreColumnSchema.extend({
  category: CoreColumnSchema.shape.category.clone().openapi({ description: "Status category" }),
  position: CoreColumnSchema.shape.position
    .clone()
    .openapi({ description: "0-based place in the board's left-to-right flow" }),
}).openapi("Column");

export const BoardSchema = CoreBoardSchema.extend({
  key: CoreBoardSchema.shape.key.clone().openapi({ example: "ASH" }),
  ownerId: CoreBoardSchema.shape.ownerId.clone().openapi({ description: "The board's owner" }),
  defaultModelTier: CoreBoardSchema.shape.defaultModelTier.clone().openapi({
    description: "The model tier of issues whose whole parent chain sets none",
  }),
  allowPrivateDestinations: CoreBoardSchema.shape.allowPrivateDestinations.clone().openapi({
    description:
      "Whether notification channels may send to private, loopback and link-local addresses",
  }),
  staleAfterMinutes: CoreBoardSchema.shape.staleAfterMinutes.clone().openapi({
    description: "Minutes without a heartbeat before a run holding one of its issues is stale",
    example: 60,
  }),
  deadAfterMinutes: CoreBoardSchema.shape.deadAfterMinutes.clone().openapi({
    description: "Minutes without a heartbeat before that run is dead and its claim is sent back",
    example: 720,
  }),
  doneOnMerge: CoreBoardSchema.shape.doneOnMerge.clone().openapi({
    description:
      "Whether an In review issue moves to the first Done column once every linked pull request is closed and at least one was merged; on by default",
  }),
  archivedAt: CoreBoardSchema.shape.archivedAt.clone().openapi({
    description: "When it was archived; null unless it is archived",
  }),
  columns: z.array(ColumnSchema).openapi({ description: "The board's columns, left to right" }),
}).openapi("Board");

const AddColumnSchema = CoreAddColumnSchema.extend({
  position: CoreAddColumnSchema.shape.position
    .clone()
    .openapi({ description: "Where to insert it; defaults to the right end" }),
}).openapi("AddColumn");

const UpdateColumnSchema = CoreUpdateColumnSchema.extend({
  position: CoreUpdateColumnSchema.shape.position
    .clone()
    .openapi({ description: "Move it here, shifting the columns in between" }),
}).openapi("UpdateColumn");

// Key rules are checked in the core so they answer with board_key_* codes.
export const CreateBoardSchema = CoreCreateBoardSchema.extend({
  key: CoreCreateBoardSchema.shape.key.clone().openapi({
    description: "2-10 uppercase letters or digits, starting with a letter",
    example: "ASH",
  }),
}).openapi("CreateBoard");

const UpdateBoardSchema = CoreUpdateBoardSchema.extend({
  key: CoreUpdateBoardSchema.shape.key.clone().openapi({
    description: "Board keys cannot change; a different key fails with board_key_immutable",
  }),
  defaultModelTier: CoreUpdateBoardSchema.shape.defaultModelTier.clone().openapi({
    description: "The model tier of issues whose whole parent chain sets none",
  }),
  allowPrivateDestinations: CoreUpdateBoardSchema.shape.allowPrivateDestinations.clone().openapi({
    description:
      "true lets notification channels send to private, loopback and link-local addresses",
  }),
  staleAfterMinutes: CoreUpdateBoardSchema.shape.staleAfterMinutes.clone().openapi({
    description: "Person only. Whole minutes, 1-43200; must stay below deadAfterMinutes",
  }),
  deadAfterMinutes: CoreUpdateBoardSchema.shape.deadAfterMinutes.clone().openapi({
    description: "Person only. Whole minutes, 1-43200; must stay above staleAfterMinutes",
  }),
  doneOnMerge: CoreUpdateBoardSchema.shape.doneOnMerge.clone().openapi({
    description:
      "false stops In review issues moving to Done when their linked pull requests are merged",
  }),
}).openapi("UpdateBoard");

const KeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
});

const ColumnParams = KeyParam.extend({
  id: z.coerce
    .number()
    .int()
    .openapi({ param: { name: "id", in: "path" }, example: 2 }),
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);

const createBoardRoute = createRoute({
  method: "post",
  path: "/boards",
  summary: "Create a board",
  request: {
    body: { required: true, content: { "application/json": { schema: CreateBoardSchema } } },
  },
  responses: {
    201: json(BoardSchema, "The new board"),
    400: error("Invalid name or board key (validation_failed, board_key_invalid)"),
    409: error("The board key is taken (board_key_taken)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const listBoardsRoute = createRoute({
  method: "get",
  path: "/boards",
  summary: "List boards",
  request: {
    query: z.object({
      includeArchived: z
        .enum(["true", "false"])
        .optional()
        .openapi({
          param: { name: "includeArchived", in: "query" },
          description: "true: archived boards are listed too",
        }),
    }),
  },
  responses: {
    200: json(
      z.object({ boards: z.array(BoardSchema) }),
      "Every board that is not archived, oldest first",
    ),
    400: error("Invalid includeArchived (validation_failed)"),
  },
});

const archiveBoardRoute = createRoute({
  method: "post",
  path: "/boards/{key}/archive",
  summary: "Archive a board: it and its issues leave lists but are still found by key",
  request: { params: KeyParam },
  responses: {
    200: json(BoardSchema, "The archived board; archiving it again changes nothing"),
    404: error("No board has this key"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const restoreBoardRoute = createRoute({
  method: "post",
  path: "/boards/{key}/restore",
  summary: "Restore an archived board",
  request: { params: KeyParam },
  responses: {
    200: json(BoardSchema, "The restored board; restoring it again changes nothing"),
    404: error("No board has this key"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const getBoardRoute = createRoute({
  method: "get",
  path: "/boards/{key}",
  summary: "Get a board by its key (case-insensitive)",
  request: { params: KeyParam },
  responses: {
    200: json(BoardSchema, "The board"),
    404: error("No board has this key"),
  },
});

const updateBoardRoute = createRoute({
  method: "patch",
  path: "/boards/{key}",
  summary: "Rename a board, or set its default model tier, stale and dead times, or done on merge",
  request: {
    params: KeyParam,
    body: { required: true, content: { "application/json": { schema: UpdateBoardSchema } } },
  },
  responses: {
    200: json(BoardSchema, "The updated board"),
    400: error(
      "Invalid name, model tier or times, dead not longer than stale (validation_failed), or an attempt to change the key (board_key_immutable)",
    ),
    403: error(
      "Agent tokens cannot set stale and dead times (person_only), or an agent token outside its held issue (outside_held_issue)",
    ),
    404: error("No board has this key"),
  },
});

const listColumnsRoute = createRoute({
  method: "get",
  path: "/boards/{key}/columns",
  summary: "List a board's columns, left to right",
  request: { params: KeyParam },
  responses: {
    200: json(z.object({ columns: z.array(ColumnSchema) }), "The board's columns"),
    404: error("No board has this key"),
  },
});

const addColumnRoute = createRoute({
  method: "post",
  path: "/boards/{key}/columns",
  summary: "Add a column",
  request: {
    params: KeyParam,
    body: { required: true, content: { "application/json": { schema: AddColumnSchema } } },
  },
  responses: {
    201: json(ColumnSchema, "The new column"),
    400: error("Invalid name, category or position (validation_failed)"),
    404: error("No board has this key"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const updateColumnRoute = createRoute({
  method: "patch",
  path: "/boards/{key}/columns/{id}",
  summary: "Rename or reorder a column",
  request: {
    params: ColumnParams,
    body: { required: true, content: { "application/json": { schema: UpdateColumnSchema } } },
  },
  responses: {
    200: json(ColumnSchema, "The updated column"),
    400: error("Invalid name or position (validation_failed)"),
    404: error("No such board, or no such column on it"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const removeColumnRoute = createRoute({
  method: "delete",
  path: "/boards/{key}/columns/{id}",
  summary: "Remove an empty column",
  request: { params: ColumnParams },
  responses: {
    204: { description: "The column is gone" },
    404: error("No such board, or no such column on it"),
    409: error(
      "It is the board's last Todo or Done column (column_category_required), or it holds issues (column_not_empty)",
    ),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

export function boardRoutes(db: Database) {
  return newRouter()
    .openapi(createBoardRoute, (c) =>
      c.json(createBoard(db, c.get("actor"), c.req.valid("json")), 201),
    )
    .openapi(listBoardsRoute, (c) => {
      const includeArchived = c.req.valid("query").includeArchived === "true";
      return c.json({ boards: listBoards(db, { includeArchived }) }, 200);
    })
    .openapi(archiveBoardRoute, (c) =>
      c.json(archiveBoard(db, c.get("actor"), c.req.valid("param").key), 200),
    )
    .openapi(restoreBoardRoute, (c) =>
      c.json(restoreBoard(db, c.get("actor"), c.req.valid("param").key), 200),
    )
    .openapi(getBoardRoute, (c) => c.json(getBoard(db, c.req.valid("param").key), 200))
    .openapi(updateBoardRoute, (c) =>
      c.json(updateBoard(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 200),
    )
    .openapi(listColumnsRoute, (c) =>
      c.json({ columns: listColumns(db, c.req.valid("param").key) }, 200),
    )
    .openapi(addColumnRoute, (c) =>
      c.json(addColumn(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 201),
    )
    .openapi(updateColumnRoute, (c) => {
      const { key, id } = c.req.valid("param");
      return c.json(updateColumn(db, c.get("actor"), key, id, c.req.valid("json")), 200);
    })
    .openapi(removeColumnRoute, (c) => {
      const { key, id } = c.req.valid("param");
      removeColumn(db, c.get("actor"), key, id);
      return c.body(null, 204);
    });
}
