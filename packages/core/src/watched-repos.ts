// The repos a board watches and its default repo (CONTEXT.md: Watched repo,
// ADR 0006). Only a repo that one of the install's GitHub connections reaches
// can be watched. A board with watched repos always has exactly one default.
// Anyone may read them; only people change them. Unwatching keeps links and
// the last-known pull request state.
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { githubConnections, watchedRepos } from "./db/schema.ts";
import { AshlogError, conflict, notFound } from "./errors.ts";
import { parse } from "./issues.ts";

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const HINT =
  "repo is owner/name, one of the repos a GitHub connection reaches (GET /github/connections); " +
  "default is true to make it the board's default repo.";

export const WatchedRepoSchema = z.object({
  /** owner/name, spelled as the connection reached it. */
  repo: z.string(),
  /** Whether this is the board's default repo; exactly one is. */
  isDefault: z.boolean(),
  createdAt: z.string(),
});
export type WatchedRepo = z.infer<typeof WatchedRepoSchema>;

const repo = z.string().trim().regex(REPO, "repo must be owner/name");
export const WatchRepoSchema = z.object({ repo, default: z.boolean().optional() });
export type WatchRepoInput = z.input<typeof WatchRepoSchema>;
/** Only `true`: a board always has one default, so a new default replaces the old. */
export const UpdateWatchedRepoSchema = z.object({ default: z.literal(true) });
export type UpdateWatchedRepoInput = z.input<typeof UpdateWatchedRepoSchema>;

type Row = typeof watchedRepos.$inferSelect;

const toWatchedRepo = (row: Row): WatchedRepo => ({
  repo: row.repo,
  isDefault: row.isDefault,
  createdAt: row.createdAt,
});

function requirePerson(actor: Actor): void {
  if (checkActor(actor).kind !== "person") {
    throw new AshlogError(
      "person_only",
      "Only a person can change which repos a board watches.",
      "Ask a person to change them in board settings or with a person token.",
    );
  }
}

const rowsOf = (db: Database, boardId: number) =>
  db
    .select()
    .from(watchedRepos)
    .where(eq(watchedRepos.boardId, boardId))
    .orderBy(asc(watchedRepos.id))
    .all();

function findRow(db: Database, boardId: number, name: string): Row | undefined {
  return db
    .select()
    .from(watchedRepos)
    .where(
      and(
        eq(watchedRepos.boardId, boardId),
        eq(sql`lower(${watchedRepos.repo})`, name.toLowerCase()),
      ),
    )
    .get();
}

function getRow(db: Database, boardId: number, boardKey: string, name: string): Row {
  const row = findRow(db, boardId, name);
  if (!row) {
    throw notFound(
      `Board ${boardKey} does not watch ${name}.`,
      `List its watched repos with GET /boards/${boardKey}/repos.`,
    );
  }
  return row;
}

/** Every repo any GitHub connection reaches, spelled as GitHub gave it, sorted. */
export function reachableRepos(db: Database): string[] {
  const all = new Map<string, string>();
  for (const { repos } of db
    .select({ repos: githubConnections.repos })
    .from(githubConnections)
    .all()) {
    for (const name of JSON.parse(repos) as string[]) all.set(name.toLowerCase(), name);
  }
  return [...all.values()].sort((a, b) => a.localeCompare(b));
}

function setDefault(db: Database, boardId: number, id: number): void {
  db.update(watchedRepos)
    .set({ isDefault: sql`${watchedRepos.id} = ${id}` })
    .where(eq(watchedRepos.boardId, boardId))
    .run();
}

/** A board's watched repos, oldest first. Anyone may read them. */
export function listWatchedRepos(db: Database, actor: Actor, boardKey: string): WatchedRepo[] {
  checkActor(actor);
  const board = getBoardRow(db, boardKey);
  return rowsOf(db, board.id).map(toWatchedRepo);
}

/** Starts watching a repo a connection reaches; the first one is the default. People only. */
export function watchRepo(
  db: Database,
  actor: Actor,
  boardKey: string,
  input: WatchRepoInput,
  now = new Date(),
): WatchedRepo {
  requirePerson(actor);
  const board = getBoardRow(db, boardKey);
  const fields = parse(WatchRepoSchema, input, HINT);
  const name = reachableRepos(db).find((r) => r.toLowerCase() === fields.repo.toLowerCase());
  if (!name) {
    throw new AshlogError(
      "repo_not_reachable",
      `No GitHub connection reaches ${fields.repo}.`,
      "Add a connection that reaches it in Settings, or pick a repo from GET /github/connections.",
    );
  }
  return db.transaction(() => {
    if (findRow(db, board.id, name)) {
      throw conflict(
        `Board ${board.key} already watches ${name}.`,
        `Make it the default with PATCH /boards/${board.key}/repos/${name}.`,
      );
    }
    const first = rowsOf(db, board.id).length === 0;
    const row = db
      .insert(watchedRepos)
      .values({ boardId: board.id, repo: name, isDefault: first, createdAt: now.toISOString() })
      .returning()
      .get();
    if (!first && fields.default) setDefault(db, board.id, row.id);
    return toWatchedRepo(getRow(db, board.id, board.key, name));
  });
}

/** Makes a watched repo the board's default repo. People only. */
export function updateWatchedRepo(
  db: Database,
  actor: Actor,
  boardKey: string,
  name: string,
  input: UpdateWatchedRepoInput,
): WatchedRepo {
  requirePerson(actor);
  const board = getBoardRow(db, boardKey);
  parse(UpdateWatchedRepoSchema, input, HINT);
  return db.transaction(() => {
    const row = getRow(db, board.id, board.key, name);
    setDefault(db, board.id, row.id);
    return toWatchedRepo(getRow(db, board.id, board.key, name));
  });
}

/**
 * Stops watching a repo. Links and last-known pull request state are kept. When
 * it was the default, the oldest repo left becomes the default. People only.
 */
export function unwatchRepo(db: Database, actor: Actor, boardKey: string, name: string): void {
  requirePerson(actor);
  const board = getBoardRow(db, boardKey);
  db.transaction(() => {
    const row = getRow(db, board.id, board.key, name);
    db.delete(watchedRepos).where(eq(watchedRepos.id, row.id)).run();
    const next = rowsOf(db, board.id)[0];
    if (row.isDefault && next) setDefault(db, board.id, next.id);
  });
}
