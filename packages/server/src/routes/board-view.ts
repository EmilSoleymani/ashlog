import {
  BoardCardSchema as CoreBoardCardSchema,
  BoardEpicSchema as CoreBoardEpicSchema,
  BoardViewSchema as CoreBoardViewSchema,
  type Database,
  getBoardView,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; extending picks up `.openapi()` (see routes/boards.ts).
const BoardCardSchema = CoreBoardCardSchema.extend({
  subIssues: CoreBoardCardSchema.shape.subIssues.clone().openapi({
    description: "Its direct children: done out of all but canceled",
  }),
  claimStale: CoreBoardCardSchema.shape.claimStale.clone().openapi({
    description: "The holding agent run is quiet past the board's stale time; false for a person",
  }),
}).openapi("BoardCard");

const BoardEpicSchema = CoreBoardEpicSchema.extend({
  progress: CoreBoardEpicSchema.shape.progress.clone().openapi({
    description: "Its direct children: done out of all but canceled",
  }),
  blocked: CoreBoardEpicSchema.shape.blocked
    .clone()
    .openapi({ description: "How many of its open direct children are Blocked" }),
  health: CoreBoardEpicSchema.shape.health
    .clone()
    .openapi({ description: "The health of its latest Update; null before the first" }),
}).openapi("BoardEpic");

const BoardViewSchema = CoreBoardViewSchema.extend({
  columns: CoreBoardViewSchema.shape.columns.clone().openapi({
    description: "The board's columns in order, each with how many cards sit in it",
  }),
  rows: z
    .array(z.object({ epic: BoardEpicSchema.nullable(), cards: z.array(BoardCardSchema) }))
    .openapi({
      description:
        "One row per epic by rank, highest first, then the No epic row (epic null); cards by rank",
    }),
}).openapi("BoardView");

const boardViewRoute = createRoute({
  method: "get",
  path: "/boards/{key}/board-view",
  summary: "The board's Board view: columns, one row per epic and its cards",
  description:
    "One call fills the Board view. Cards are an epic's direct children and top-level " +
    "issues outside any epic; sub-issues are never cards, and every count covers direct " +
    "children only. Archived issues stay hidden.",
  request: {
    params: z.object({
      key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
    }),
  },
  responses: {
    200: {
      description: "The Board view",
      content: { "application/json": { schema: BoardViewSchema } },
    },
    404: {
      description: "No board has this key",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function boardViewRoutes(db: Database) {
  return newRouter().openapi(boardViewRoute, (c) =>
    c.json(getBoardView(db, c.req.valid("param").key), 200),
  );
}
