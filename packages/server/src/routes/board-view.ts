import {
  BoardCardSchema as CoreBoardCardSchema,
  BoardEpicSchema as CoreBoardEpicSchema,
  BoardViewSchema as CoreBoardViewSchema,
  IssueTreeRowSchema as CoreIssueTreeRowSchema,
  type Database,
  getBoardView,
  getIssueTree,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { PullRequestSchema } from "./pull-requests.ts";

// Shapes come from the core; extending picks up `.openapi()` (see routes/boards.ts).
const BoardCardSchema = CoreBoardCardSchema.extend({
  linkedPullRequests: z
    .array(PullRequestSchema)
    .openapi({ description: "Its linked pull requests, each with its CI rollup" }),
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

const IssueTreeRowSchema = CoreIssueTreeRowSchema.extend({
  open: CoreIssueTreeRowSchema.shape.open
    .clone()
    .openapi({ description: "False once it is closed (Done or Canceled)" }),
  subIssues: CoreIssueTreeRowSchema.shape.subIssues.clone().openapi({
    description: "Its direct children: done out of all but canceled",
  }),
}).openapi("IssueTreeRow");

const IssueTreeSchema = z
  .object({
    children: z
      .array(IssueTreeRowSchema.extend({ children: z.array(IssueTreeRowSchema) }))
      .openapi({ description: "Direct children in key order, each with its own children" }),
  })
  .openapi("IssueTree");

const issueTreeRoute = createRoute({
  method: "get",
  path: "/issues/{ref}/tree",
  summary: "An issue's children and their children, as a tree",
  description:
    "Fills an epic page's Tickets view in one call: the issue's direct children, each with " +
    "its own children, since the hierarchy stops at three levels. Archived issues stay hidden.",
  request: {
    params: z.object({
      ref: z.string().openapi({ param: { name: "ref", in: "path" }, example: "ASH-1" }),
    }),
  },
  responses: {
    200: {
      description: "The tree under the issue",
      content: { "application/json": { schema: IssueTreeSchema } },
    },
    404: {
      description: "No issue has this key or id",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function boardViewRoutes(db: Database) {
  return newRouter()
    .openapi(boardViewRoute, (c) => c.json(getBoardView(db, c.req.valid("param").key), 200))
    .openapi(issueTreeRoute, (c) => c.json(getIssueTree(db, c.req.valid("param").ref), 200));
}
