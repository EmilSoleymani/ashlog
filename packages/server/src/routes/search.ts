import { type Database, SearchIssuesSchema, searchIssues } from "@ashlog/core";
import { createRoute } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { IssuePageSchema, ListIssuesQuery } from "./issues.ts";

const query = (name: string, description: string) => ({
  param: { name, in: "query" as const },
  description,
});

const SearchIssuesQuery = ListIssuesQuery.extend({
  q: SearchIssuesSchema.shape.q
    .clone()
    .openapi(
      query(
        "q",
        "Words to find in titles and descriptions (each word, or the start of one), or an issue key; an exact key or old key comes first",
      ),
    ),
  board: SearchIssuesSchema.shape.board
    .clone()
    .openapi(
      query("board", "Only this board's issues; repeat it for several. Every board when left out"),
    ),
});

export const SearchPageSchema = IssuePageSchema.extend({
  issues: IssuePageSchema.shape.issues.clone().openapi({
    description: "Exact key match first, then most relevant first; concise unless detail=full",
  }),
}).openapi("SearchPage");

const searchIssuesRoute = createRoute({
  method: "get",
  path: "/search/issues",
  summary: "Search issues across boards by text or key, with the list filters, 25 a page",
  request: { query: SearchIssuesQuery },
  responses: {
    200: {
      description: "A page of matching issues",
      content: { "application/json": { schema: SearchPageSchema } },
    },
    400: {
      description: "Missing q, or an invalid filter, label, limit or cursor (validation_failed)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    404: {
      description: "No board has a key given in board",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function searchRoutes(db: Database) {
  return newRouter().openapi(searchIssuesRoute, (c) =>
    c.json(searchIssues(db, c.req.valid("query")), 200),
  );
}
