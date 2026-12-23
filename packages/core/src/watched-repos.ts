// The repos a board watches and its default repo (CONTEXT.md: Watched repo,
// ADR 0006). Only a repo that one of the install's GitHub connections reaches
// can be watched. A board with watched repos always has exactly one default.
// Anyone may read them; only people change them. Unwatching keeps links and
// the last-known pull request state. CI reporting (ADR 0016) is a per-board
// toggle on a watched repo, on for at most one board per repo, with an ignore
// list of check-name globs.
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, githubConnections, watchedRepos } from "./db/schema.ts";
import { AshlogError, conflict, notFound } from "./errors.ts";
import { parse } from "./issues.ts";
import { publishChange, SYNC_CHANGED } from "./live.ts";

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const HINT =
  "repo is owner/name, one of the repos a GitHub connection reaches (GET /github/connections); " +
  "default is true to make it the board's default repo; reportCi turns CI reporting on or off; " +
  "ciIgnore is a list of check names to skip, * and ? as globs (codecov/*).";
/** Shown on the toggle when no connection reaching the repo can read check runs. */
export const CI_STATUSES_ONLY_WARNING =
  "Only commit statuses are visible, so GitHub Actions failures won't be reported. " +
  "Use a GitHub App connection.";
const MAX_IGNORES = 50;

export const WatchedRepoSchema = z.object({
  /** owner/name, spelled as the connection reached it. */
  repo: z.string(),
  /** Whether this is the board's default repo; exactly one is. */
  isDefault: z.boolean(),
  /** CI reporting: file this repo's failing checks as CI failure issues on this board. */
  reportCi: z.boolean(),
  /** Check names CI reporting skips; `*` and `?` are globs. */
  ciIgnore: z.array(z.string()),
  /** Why CI reporting would miss failures here (fine-grained tokens only), else null. */
  ciWarning: z.string().nullable(),
  createdAt: z.string(),
});
export type WatchedRepo = z.infer<typeof WatchedRepoSchema>;

const repo = z.string().trim().regex(REPO, "repo must be owner/name");
export const WatchRepoSchema = z.object({ repo, default: z.boolean().optional() });
export type WatchRepoInput = z.input<typeof WatchRepoSchema>;
const ignore = z
  .array(z.string().trim().min(1, "ciIgnore entries cannot be empty").max(200))
  .max(MAX_IGNORES, `ciIgnore holds at most ${MAX_IGNORES} names`);
/**
 * `default` is only `true`: a board always has one default, so a new default
 * replaces the old. At least one field must be given.
 */
export const UpdateWatchedRepoSchema = z
  .object({
    default: z.literal(true).optional(),
    reportCi: z.boolean().optional(),
    ciIgnore: ignore.optional(),
  })
  .refine((v) => Object.values(v).some((f) => f !== undefined), {
    message: "Give default, reportCi or ciIgnore",
  });
export type UpdateWatchedRepoInput = z.input<typeof UpdateWatchedRepoSchema>;

type Row = typeof watchedRepos.$inferSelect;

function toWatchedRepo(db: Database, row: Row): WatchedRepo {
  return {
    repo: row.repo,
    isDefault: row.isDefault,
    reportCi: row.reportCi,
    ciIgnore: JSON.parse(row.ciIgnore) as string[],
    ciWarning: statusesOnly(db, row.repo) ? CI_STATUSES_ONLY_WARNING : null,
    createdAt: row.createdAt,
  };
}

/**
 * Whether every connection that reaches the repo is a fine-grained token,
 * which can read commit statuses but not check runs (ADR 0016). Classic tokens
 * and Apps see both; a repo no connection reaches gets no warning.
 */
function statusesOnly(db: Database, repo: string): boolean {
  const name = repo.toLowerCase();
  const reaching = db
    .select({
      kind: githubConnections.kind,
      tokenType: githubConnections.tokenType,
      repos: githubConnections.repos,
    })
    .from(githubConnections)
    .all()
    .filter((c) => (JSON.parse(c.repos) as string[]).some((r) => r.toLowerCase() === name));
  return (
    reaching.length > 0 &&
    reaching.every((c) => c.kind === "token" && c.tokenType === "fine_grained")
  );
}

/**
 * Whether CI reporting skips a check: its name matches one of the ignore
 * list's globs, where `*` is any run of characters and `?` one, case ignored.
 */
export function ciCheckIgnored(ciIgnore: readonly string[], checkName: string): boolean {
  return ciIgnore.some((glob) => {
    const body = glob
      .split("")
      .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[\\^$.|+()[\]{}]/g, "\\$&")))
      .join("");
    return new RegExp(`^${body}$`, "i").test(checkName);
  });
}

/** The other board that reports CI failures for this repo, if any. */
function ciReporter(db: Database, row: Row): string | undefined {
  return db
    .select({ key: boards.key })
    .from(watchedRepos)
    .innerJoin(boards, eq(boards.id, watchedRepos.boardId))
    .where(
      and(
        eq(sql`lower(${watchedRepos.repo})`, row.repo.toLowerCase()),
        eq(watchedRepos.reportCi, true),
        ne(watchedRepos.id, row.id),
      ),
    )
    .get()?.key;
}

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
  return rowsOf(db, board.id).map((row) => toWatchedRepo(db, row));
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
    publishChange(db, SYNC_CHANGED);
    return toWatchedRepo(db, getRow(db, board.id, board.key, name));
  });
}

/**
 * Changes a watched repo: makes it the board's default repo, turns CI
 * reporting on or off, or sets its ignore list. CI reporting is on for at most
 * one board per repo, so turning it on where another board has it is refused.
 * People only, never through MCP (ADR 0010).
 */
export function updateWatchedRepo(
  db: Database,
  actor: Actor,
  boardKey: string,
  name: string,
  input: UpdateWatchedRepoInput,
): WatchedRepo {
  requirePerson(actor);
  const board = getBoardRow(db, boardKey);
  const fields = parse(UpdateWatchedRepoSchema, input, HINT);
  return db.transaction(() => {
    const row = getRow(db, board.id, board.key, name);
    if (fields.reportCi) {
      const other = ciReporter(db, row);
      if (other) {
        throw new AshlogError(
          "ci_reporting_taken",
          `Board ${other} already reports CI failures for ${row.repo}.`,
          `Turn CI reporting off for ${row.repo} on board ${other} first; only one board may report a repo's CI failures.`,
        );
      }
    }
    if (fields.default) setDefault(db, board.id, row.id);
    const set: Partial<Row> = {};
    if (fields.reportCi !== undefined) set.reportCi = fields.reportCi;
    if (fields.ciIgnore !== undefined) set.ciIgnore = JSON.stringify([...new Set(fields.ciIgnore)]);
    if (Object.keys(set).length > 0) {
      db.update(watchedRepos).set(set).where(eq(watchedRepos.id, row.id)).run();
    }
    return toWatchedRepo(db, getRow(db, board.id, board.key, name));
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
    publishChange(db, SYNC_CHANGED);
  });
}
