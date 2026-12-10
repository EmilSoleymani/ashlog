import {
  QuestionQueuePageSchema as CoreQuestionQueuePageSchema,
  QuestionQueueQuerySchema as CoreQuestionQueueQuerySchema,
  QueuedQuestionSchema as CoreQueuedQuestionSchema,
  type Database,
  questionQueue,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { ConciseIssueSchema, QuestionSchema } from "./issues.ts";

const query = (name: string, description: string) => ({
  param: { name, in: "query" as const },
  description,
});

const QuestionQueueQuery = z.object({
  board: CoreQuestionQueueQuerySchema.shape.board
    .clone()
    .openapi(
      query(
        "board",
        "Only questions on this board's issues; repeat it for several. Every board when left out",
      ),
    ),
  cursor: CoreQuestionQueueQuerySchema.shape.cursor
    .clone()
    .openapi(query("cursor", "The nextCursor of the previous page")),
});

const QueuedQuestionSchema = CoreQueuedQuestionSchema.extend({
  question: QuestionSchema,
  issue: ConciseIssueSchema.openapi({ description: "The issue the question is on" }),
  waiting: CoreQueuedQuestionSchema.shape.waiting.clone().openapi({
    description:
      "How many open issues wait behind that issue: blocked by it directly or further down the blocked-by chain, each counted once",
  }),
}).openapi("QueuedQuestion");

const QuestionQueuePageSchema = CoreQuestionQueuePageSchema.extend({
  questions: z.array(QueuedQuestionSchema).openapi({
    description: "Most issues waiting behind first, then oldest, then highest issue rank",
  }),
  total: CoreQuestionQueuePageSchema.shape.total
    .clone()
    .openapi({ description: "Every open question in the queue across all pages, for a badge" }),
  nextCursor: CoreQuestionQueuePageSchema.shape.nextCursor
    .clone()
    .openapi({ description: "Pass back as cursor for the next page; null on the last page" }),
}).openapi("QuestionQueuePage");

const questionQueueRoute = createRoute({
  method: "get",
  path: "/questions",
  summary: "The question queue: every open question across boards, 25 a page",
  request: { query: QuestionQueueQuery },
  responses: {
    200: {
      description: "A page of open questions with their issues",
      content: { "application/json": { schema: QuestionQueuePageSchema } },
    },
    400: {
      description: "An invalid cursor (validation_failed)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    404: {
      description: "No board has a key given in board",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function questionRoutes(db: Database) {
  return newRouter().openapi(questionQueueRoute, (c) =>
    c.json(questionQueue(db, c.req.valid("query")), 200),
  );
}
