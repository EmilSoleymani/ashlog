import {
  UpdateWatchedRepoSchema as CoreUpdateSchema,
  WatchedRepoSchema as CoreWatchedRepoSchema,
  WatchRepoSchema as CoreWatchSchema,
  type Database,
  listWatchedRepos,
  unwatchRepo,
  updateWatchedRepo,
  watchRepo,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const WatchedRepoSchema = CoreWatchedRepoSchema.extend({
  repo: CoreWatchedRepoSchema.shape.repo.clone().openapi({
    description: "owner/name, spelled as the connection reached it",
    example: "octo/game",
  }),
  isDefault: CoreWatchedRepoSchema.shape.isDefault
    .clone()
    .openapi({ description: "The board's default repo; exactly one watched repo is" }),
  reportCi: CoreWatchedRepoSchema.shape.reportCi.clone().openapi({
    description:
      "CI reporting: this board files the repo's CI failures; at most one board per repo",
  }),
  ciIgnore: CoreWatchedRepoSchema.shape.ciIgnore.clone().openapi({
    description: "Check names CI reporting skips; * and ? are globs",
    example: ["codecov/*"],
  }),
  ciWarning: CoreWatchedRepoSchema.shape.ciWarning.clone().openapi({
    description:
      "Set when every connection reaching the repo is a fine-grained token, which sees commit statuses but not check runs",
  }),
}).openapi("WatchedRepo");

const WatchSchema = CoreWatchSchema.extend({
  repo: CoreWatchSchema.shape.repo.clone().openapi({
    description: "owner/name of a repo one of the GitHub connections reaches",
    example: "octo/game",
  }),
  default: CoreWatchSchema.shape.default.clone().openapi({
    description: "true makes it the default repo; the first watched repo always is",
  }),
}).openapi("WatchRepo");

const UpdateSchema = CoreUpdateSchema.clone().openapi("UpdateWatchedRepo", {
  description:
    "Give at least one. default (only true) makes this the default repo in place of the old one; " +
    "reportCi turns CI reporting on or off; ciIgnore replaces the list of check-name globs to skip.",
  example: { reportCi: true, ciIgnore: ["codecov/*"] },
});

const KeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
});
const RepoParams = KeyParam.extend({
  owner: z.string().openapi({ param: { name: "owner", in: "path" }, example: "octo" }),
  name: z.string().openapi({ param: { name: "name", in: "path" }, example: "game" }),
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
const PERSON_ONLY = "Agent tokens cannot change watched repos (person_only)";

const listRoute = createRoute({
  method: "get",
  path: "/boards/{key}/repos",
  summary: "List the repos a board watches",
  request: { params: KeyParam },
  responses: {
    200: json(z.object({ repos: z.array(WatchedRepoSchema) }), "Oldest first"),
    404: error("No board has this key"),
  },
});

const watchRoute = createRoute({
  method: "post",
  path: "/boards/{key}/repos",
  summary: "Watch a repo a GitHub connection reaches (people only)",
  request: { params: KeyParam, body: body(WatchSchema) },
  responses: {
    201: json(WatchedRepoSchema, "The watched repo"),
    400: error("Not owner/name (validation_failed); no connection reaches it (repo_not_reachable)"),
    403: error(PERSON_ONLY),
    404: error("No board has this key"),
    409: error("The board already watches it (conflict)"),
  },
});

const updateRoute = createRoute({
  method: "patch",
  path: "/boards/{key}/repos/{owner}/{name}",
  summary: "Make a watched repo the default, or set its CI reporting (people only)",
  request: { params: RepoParams, body: body(UpdateSchema) },
  responses: {
    200: json(WatchedRepoSchema, "The watched repo after the change"),
    400: error("Invalid fields (validation_failed)"),
    403: error(PERSON_ONLY),
    404: error("No such board, or the board does not watch the repo"),
    409: error("Another board already reports CI failures for the repo (ci_reporting_taken)"),
  },
});

const unwatchRoute = createRoute({
  method: "delete",
  path: "/boards/{key}/repos/{owner}/{name}",
  summary: "Stop watching a repo; links and pull request state are kept (people only)",
  description: "When it was the default, the oldest repo left becomes the default.",
  request: { params: RepoParams },
  responses: {
    204: { description: "The board no longer watches the repo" },
    403: error(PERSON_ONLY),
    404: error("No such board, or the board does not watch the repo"),
  },
});

export function watchedRepoRoutes(db: Database) {
  return newRouter()
    .openapi(listRoute, (c) =>
      c.json({ repos: listWatchedRepos(db, c.get("actor"), c.req.valid("param").key) }, 200),
    )
    .openapi(watchRoute, (c) =>
      c.json(watchRepo(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 201),
    )
    .openapi(updateRoute, (c) => {
      const { key, owner, name } = c.req.valid("param");
      return c.json(
        updateWatchedRepo(db, c.get("actor"), key, `${owner}/${name}`, c.req.valid("json")),
        200,
      );
    })
    .openapi(unwatchRoute, (c) => {
      const { key, owner, name } = c.req.valid("param");
      unwatchRepo(db, c.get("actor"), key, `${owner}/${name}`);
      return c.body(null, 204);
    });
}
