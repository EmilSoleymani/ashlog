// Write-back (CONTEXT.md, ADR 0006): what Ashlog writes to GitHub for a
// connection, each feature behind its own toggle, off by default. "comments"
// puts one back-link comment per link on an open linked pull request;
// "statuses" puts an "Ashlog: ASH-42" commit status on each of its heads. The
// poller runs this after it reads a repo's open list. What was written is noted
// on the link, and GitHub is asked before each write, so a write whose answer
// was lost is never repeated.
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "./actors.ts";
import type { Database } from "./db/index.ts";
import { githubConnections, pullRequestLinks, pullRequests } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import {
  type GitHubClient,
  GitHubError,
  WRITE_BACK_FEATURES,
  type WriteBackFeature,
} from "./github.ts";
import { refreshInstall } from "./github-apps.ts";
import {
  type GitHubConnection,
  type GitHubConnectionContext,
  getRow,
  installMayWrite,
  type Row,
  requirePerson,
  toConnection,
  wasRefused,
  writeBackToggles,
} from "./github-connections.ts";
import { getIssue, parse } from "./issues.ts";

/** After GitHub refused or failed a write, it is tried again this much later. */
export const WRITE_RETRY_MS = 5 * 60_000;
const DEFAULT_PUBLIC_URL = "http://127.0.0.1:3000";
const PAGE = 100;

export const GitHubWriteBackSchema = z
  .object({ comments: z.boolean().optional(), statuses: z.boolean().optional() })
  .refine((v) => v.comments !== undefined || v.statuses !== undefined, "needs a toggle to change");
export type GitHubWriteBackInput = z.input<typeof GitHubWriteBackSchema>;

/**
 * Turns a connection's write-back toggles on or off. Turning one on for an
 * installed App first asks GitHub what the install allows, so a missing
 * permission shows at once. People only.
 */
export async function setGitHubWriteBack(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  id: number,
  input: GitHubWriteBackInput,
  now = new Date(),
): Promise<GitHubConnection> {
  requirePerson(actor);
  const fields = parse(
    GitHubWriteBackSchema,
    input,
    "Send comments, statuses or both, as booleans.",
  );
  const row = getRow(db, id);
  const turnsOn = fields.comments === true || fields.statuses === true;
  if (turnsOn && row.kind === "app" && row.installationId !== null) {
    await refreshInstall(db, ctx, id, now);
  }
  const updated = db
    .update(githubConnections)
    .set({
      ...(fields.comments === undefined ? {} : { writeBackComments: fields.comments }),
      ...(fields.statuses === undefined ? {} : { writeBackStatuses: fields.statuses }),
      writeBackRefused: JSON.stringify(
        WRITE_BACK_FEATURES.filter((f) => fields[f] === undefined && wasRefused(row, f)),
      ),
      updatedAt: now.toISOString(),
    })
    .where(eq(githubConnections.id, id))
    .returning()
    .get() as Row | undefined;
  // Gone while GitHub was asked: getRow says so.
  return toConnection(updated ?? getRow(db, id), now);
}

/** The commit status context for an issue. */
export const statusContext = (key: string) => `Ashlog: ${key}`;

/** True for a commit status that write-back made, which says nothing about CI. */
export const isAshlogStatus = (context: string) =>
  /^Ashlog: [A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$/i.test(context);

/** The back-link comment for an issue. No title: the pull request may be public. */
export const backLinkComment = (key: string, url: string) => `Ashlog: [${key}](${url})`;

interface PendingLink {
  issueId: number;
  pullRequestId: number;
  number: number;
  headSha: string;
}

/** The links of a repo's open pull requests that a feature has not written for yet. */
function pendingLinks(db: Database, repo: string, feature: WriteBackFeature): PendingLink[] {
  return db
    .select({
      issueId: pullRequestLinks.issueId,
      pullRequestId: pullRequests.id,
      number: pullRequests.number,
      headSha: sql<string>`${pullRequests.headSha}`,
    })
    .from(pullRequestLinks)
    .innerJoin(pullRequests, eq(pullRequests.id, pullRequestLinks.pullRequestId))
    .where(
      and(
        eq(sql`lower(${pullRequests.repo})`, repo.toLowerCase()),
        inArray(pullRequests.state, ["open", "draft"]),
        isNotNull(pullRequests.headSha),
        isNull(pullRequestLinks.removedAt),
        feature === "comments"
          ? isNull(pullRequestLinks.commentedAt)
          : or(
              isNull(pullRequestLinks.statusSha),
              ne(pullRequestLinks.statusSha, pullRequests.headSha),
            ),
      ),
    )
    .orderBy(asc(pullRequests.number), asc(pullRequestLinks.issueId))
    .all();
}

/** The oldest connection that reaches the repo with the feature on. */
function writerFor(db: Database, repo: string, feature: WriteBackFeature): Row | undefined {
  return db
    .select()
    .from(githubConnections)
    .orderBy(asc(githubConnections.id))
    .all()
    .find(
      (row) =>
        writeBackToggles(row)[feature] &&
        (row.kind !== "app" || row.installationId !== null) &&
        (JSON.parse(row.repos) as string[]).some((r) => r.toLowerCase() === repo.toLowerCase()),
    );
}

/** Whether any item of a GitHub list matches, reading pages until one does. */
async function listHas<T>(client: GitHubClient, path: string, matches: (item: T) => boolean) {
  try {
    for (let page = 1; ; page++) {
      const { data } = await client.get<T[]>(`${path}?per_page=${PAGE}&page=${page}`);
      if (data.some(matches)) return true;
      if (data.length < PAGE) return false;
    }
  } finally {
    client.forget((held) => held.startsWith(`${path}?`));
  }
}

/** Writes a feature's comment or status for one link, unless GitHub has it. True when it wrote. */
async function writeOne(
  client: GitHubClient,
  repo: string,
  feature: WriteBackFeature,
  link: PendingLink,
  issue: { key: string; url: string },
): Promise<boolean> {
  if (feature === "comments") {
    const path = `/repos/${repo}/issues/${link.number}/comments`;
    const body = backLinkComment(issue.key, issue.url);
    if (await listHas<{ body?: string }>(client, path, (c) => c.body?.trim() === body))
      return false;
    await client.request("POST", path, { body });
    return true;
  }
  const context = statusContext(issue.key);
  // GitHub ignores the case of a context.
  const same = (s: { context: string }) => s.context.toLowerCase() === context.toLowerCase();
  if (await listHas(client, `/repos/${repo}/commits/${link.headSha}/statuses`, same)) return false;
  await client.request("POST", `/repos/${repo}/statuses/${link.headSha}`, {
    state: "success",
    context,
    description: "Linked issue in Ashlog",
    target_url: issue.url,
  });
  return true;
}

/**
 * GitHub's answer to a credential without the permission: "Resource not
 * accessible by ...", or a 404 to a classic token without the scope. Its other
 * 403s, such as a locked conversation, are about one pull request.
 */
const isMissingPermission = (error: unknown, writer: Row) =>
  error instanceof GitHubError &&
  ((error.githubStatus === 403 && /not accessible by/i.test(error.message)) ||
    (error.githubStatus === 404 && writer.tokenType === "classic"));

function setRefused(db: Database, id: number, feature: WriteBackFeature, refused: boolean): void {
  const row = db.select().from(githubConnections).where(eq(githubConnections.id, id)).get();
  if (!row || wasRefused(row, feature) === refused) return;
  const others = WRITE_BACK_FEATURES.filter((f) => f !== feature && wasRefused(row, f));
  db.update(githubConnections)
    .set({ writeBackRefused: JSON.stringify(refused ? [...others, feature] : others) })
    .where(eq(githubConnections.id, id))
    .run();
}

export interface WriteBackResult {
  written: number;
  /** `<repo>#<number> comments` or `statuses`, with why. */
  failed: { list: string; error: unknown }[];
}

/**
 * Write-back for one repo at a time, through the oldest connection that reaches
 * it with the feature on. A missing permission stops the feature for that
 * connection and shows in Settings; any other failure only skips its pull
 * request. Both are tried again WRITE_RETRY_MS later, a missing permission at
 * once when the connection was changed or checked.
 */
export function createWriteBack(
  db: Database,
  ctx: GitHubConnectionContext,
  options: {
    clock: () => Date;
    clientFor: (row: Row) => GitHubClient;
    publicUrl?: string | undefined;
  },
): (repo: string) => Promise<WriteBackResult> {
  const { clock, clientFor } = options;
  const base = (options.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
  /** When a feature of a connection, or one link, may be tried again. */
  const retryAt = new Map<string, number>();
  const waiting = (key: string) => (retryAt.get(key) ?? 0) > clock().getTime();
  const later = (key: string) => {
    for (const [held, at] of retryAt) if (at <= clock().getTime()) retryAt.delete(held);
    retryAt.set(key, clock().getTime() + WRITE_RETRY_MS);
  };

  async function run(repo: string, feature: WriteBackFeature, result: WriteBackResult) {
    const writer = writerFor(db, repo, feature);
    if (!writer) return;
    const links = pendingLinks(db, repo, feature);
    const whole = `${writer.id}:${writer.updatedAt}:${feature}`;
    if (links.length === 0 || waiting(whole)) return;
    const lacks = !installMayWrite(writer, feature) || wasRefused(writer, feature);
    if (writer.kind === "app" && lacks) {
      // The new permission may have been approved since the last look.
      later(whole);
      try {
        await refreshInstall(db, ctx, writer.id, clock());
      } catch (error) {
        result.failed.push({ list: `${repo} ${feature}`, error });
        return;
      }
      if (!installMayWrite(getRow(db, writer.id), feature)) return;
      retryAt.delete(whole);
    }
    for (const link of links) {
      const one = `${whole}:${link.issueId}:${link.pullRequestId}`;
      if (waiting(one)) continue;
      const { key } = getIssue(db, link.issueId);
      try {
        const issue = { key, url: `${base}/issues/${key}` };
        if (await writeOne(clientFor(writer), repo, feature, link, issue)) {
          result.written++;
          setRefused(db, writer.id, feature, false);
        }
        db.update(pullRequestLinks)
          .set(
            feature === "comments"
              ? { commentedAt: clock().toISOString() }
              : { statusSha: link.headSha },
          )
          .where(
            and(
              eq(pullRequestLinks.issueId, link.issueId),
              eq(pullRequestLinks.pullRequestId, link.pullRequestId),
            ),
          )
          .run();
      } catch (error) {
        // Turned off in the middle of the pass.
        if (error instanceof AshlogError && error.code === "github_read_only") return;
        result.failed.push({ list: `${repo}#${link.number} ${feature}`, error });
        if (isMissingPermission(error, writer)) {
          setRefused(db, writer.id, feature, true);
          later(whole);
          return;
        }
        later(one);
      }
    }
  }

  return async (repo) => {
    const result: WriteBackResult = { written: 0, failed: [] };
    for (const feature of WRITE_BACK_FEATURES) await run(repo, feature, result);
    return result;
  };
}
