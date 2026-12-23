import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./db/index.ts";
import { agents, pullRequestLinks, pullRequests, runs } from "./db/schema.ts";
import { getIssue } from "./issues.ts";

// PRs in flight (CONTEXT.md: PRs in flight, ADR 0007): every open pull request
// on a watched repo, grouped by the agent behind it, with an Unlinked group for
// those tied to no issue. The agent comes from the run that handed a linked
// pull request back or linked it, else from the run its `Ashlog-Run` trailer
// names; a pull request neither names has no agent, and only its GitHub author shows.

export const InFlightIssueSchema = z.object({
  key: z.string(),
  title: z.string(),
});

export const InFlightPullRequestSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
  url: z.string(),
  title: z.string().nullable(),
  /** Open, or a draft. */
  state: z.enum(["open", "draft"]),
  branch: z.string().nullable(),
  /** The GitHub login that opened it; agents usually open pull requests as the owner. */
  author: z.string().nullable(),
  openedAt: z.string().nullable(),
  /** The issues it is linked to now; empty in the Unlinked group. */
  issues: z.array(InFlightIssueSchema),
});
export type InFlightIssue = z.infer<typeof InFlightIssueSchema>;
export type InFlightPullRequest = z.infer<typeof InFlightPullRequestSchema>;

export const InFlightGroupSchema = z.object({
  /** The agent behind these pull requests; null for those no run tells the agent of. */
  agent: z.string().nullable(),
  pullRequests: z.array(InFlightPullRequestSchema),
});
export type InFlightGroup = z.infer<typeof InFlightGroupSchema>;

export const PullRequestsInFlightSchema = z.object({
  /** One group per agent by name, then the group with no agent. */
  groups: z.array(InFlightGroupSchema),
  /** Open pull requests linked to no issue, whatever their agent. */
  unlinked: z.array(InFlightPullRequestSchema),
});
export type PullRequestsInFlight = z.infer<typeof PullRequestsInFlightSchema>;

/** Lists the open pull requests of every watched repo, grouped by agent, and those linked to no issue. */
export function getPullRequestsInFlight(db: Database): PullRequestsInFlight {
  const open = db
    .select()
    .from(pullRequests)
    .where(
      and(
        inArray(pullRequests.state, ["open", "draft"]),
        sql`exists (select 1 from watched_repos w where lower(w.repo) = lower(${pullRequests.repo}))`,
      ),
    )
    .orderBy(asc(sql`lower(${pullRequests.repo})`), asc(pullRequests.number))
    .all();
  if (open.length === 0) return { groups: [], unlinked: [] };
  const ids = open.map((p) => p.id);
  // Newest link first, so the latest run to touch a pull request is its agent.
  const links = db
    .select({
      pullRequestId: pullRequestLinks.pullRequestId,
      issueId: pullRequestLinks.issueId,
      runId: pullRequestLinks.runId,
    })
    .from(pullRequestLinks)
    .where(and(inArray(pullRequestLinks.pullRequestId, ids), isNull(pullRequestLinks.removedAt)))
    .orderBy(desc(pullRequestLinks.createdAt), desc(pullRequestLinks.issueId))
    .all();
  const runIds = new Set([
    ...links.flatMap((l) => (l.runId === null ? [] : [l.runId])),
    ...open.flatMap((p) => (p.runId === null ? [] : [p.runId])),
  ]);
  const agentOfRun = new Map(
    runIds.size === 0
      ? []
      : db
          .select({ runId: runs.id, agent: agents.name })
          .from(runs)
          .innerJoin(agents, eq(agents.id, runs.agentId))
          .where(inArray(runs.id, [...runIds]))
          .all()
          .map((r) => [r.runId, r.agent] as const),
  );
  const issues = new Map<number, z.infer<typeof InFlightIssueSchema>>();
  const issueOf = (id: number) => {
    let found = issues.get(id);
    if (!found) {
      const issue = getIssue(db, id);
      found = { key: issue.key, title: issue.title };
      issues.set(id, found);
    }
    return found;
  };
  const byAgent = new Map<string | null, InFlightPullRequest[]>();
  const unlinked: InFlightPullRequest[] = [];
  for (const row of open) {
    const mine = links.filter((l) => l.pullRequestId === row.id);
    const pull: InFlightPullRequest = {
      repo: row.repo,
      number: row.number,
      url: row.url,
      title: row.title,
      state: row.state === "draft" ? "draft" : "open",
      branch: row.branch,
      author: row.author,
      openedAt: row.openedAt,
      issues: mine.map((l) => issueOf(l.issueId)),
    };
    if (mine.length === 0) {
      unlinked.push(pull);
      continue;
    }
    const runId = mine.find((l) => l.runId !== null)?.runId ?? row.runId;
    const agent = (runId === null ? undefined : agentOfRun.get(runId)) ?? null;
    byAgent.set(agent, [...(byAgent.get(agent) ?? []), pull]);
  }
  const named = [...byAgent.keys()]
    .filter((a): a is string => a !== null)
    .sort((a, b) => a.localeCompare(b));
  const order = byAgent.has(null) ? [...named, null] : named;
  return {
    groups: order.map((agent) => ({ agent, pullRequests: byAgent.get(agent) ?? [] })),
    unlinked,
  };
}
