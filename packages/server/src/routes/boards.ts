import {
  BoardSchema as CoreBoardSchema,
  CreateBoardSchema as CoreCreateBoardSchema,
  UpdateBoardSchema as CoreUpdateBoardSchema,
  createBoard,
  type Database,
  getBoard,
  listBoards,
  updateBoard,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Request and response shapes come from the core's Drizzle-made schemas; the
// routes only add OpenAPI names and examples. The core builds its schemas before
// @hono/zod-openapi adds `.openapi()` to Zod, so each one is cloned first to pick
// up that method.
const BoardSchema = CoreBoardSchema.extend({
  key: CoreBoardSchema.shape.key.clone().openapi({ example: "ASH" }),
  ownerId: CoreBoardSchema.shape.ownerId.clone().openapi({ description: "The board's owner" }),
}).openapi("Board");

// Key rules are checked in the core so they answer with board_key_* codes.
const CreateBoardSchema = CoreCreateBoardSchema.extend({
  key: CoreCreateBoardSchema.shape.key.clone().openapi({
    description: "2-10 uppercase letters or digits, starting with a letter",
    example: "ASH",
  }),
}).openapi("CreateBoard");

const UpdateBoardSchema = CoreUpdateBoardSchema.extend({
  key: CoreUpdateBoardSchema.shape.key.clone().openapi({
    description: "Board keys cannot change; a different key fails with board_key_immutable",
  }),
}).openapi("UpdateBoard");

const KeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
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
  },
});

const listBoardsRoute = createRoute({
  method: "get",
  path: "/boards",
  summary: "List boards",
  responses: {
    200: json(z.object({ boards: z.array(BoardSchema) }), "Every board, oldest first"),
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
  summary: "Rename a board",
  request: {
    params: KeyParam,
    body: { required: true, content: { "application/json": { schema: UpdateBoardSchema } } },
  },
  responses: {
    200: json(BoardSchema, "The updated board"),
    400: error("Invalid name, or an attempt to change the key (board_key_immutable)"),
    404: error("No board has this key"),
  },
});

export function boardRoutes(db: Database) {
  return newRouter()
    .openapi(createBoardRoute, (c) => c.json(createBoard(db, c.req.valid("json")), 201))
    .openapi(listBoardsRoute, (c) => c.json({ boards: listBoards(db) }, 200))
    .openapi(getBoardRoute, (c) => c.json(getBoard(db, c.req.valid("param").key), 200))
    .openapi(updateBoardRoute, (c) =>
      c.json(updateBoard(db, c.req.valid("param").key, c.req.valid("json")), 200),
    );
}
