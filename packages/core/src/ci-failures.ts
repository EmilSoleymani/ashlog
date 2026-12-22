// CI failure issues (CONTEXT.md: CI failure issue, CI reporting; ADR 0016). For
// each repo with CI reporting on, the poller reads the default branch head and
// every tag pushed in the last 24 hours, and files what fails: one issue per
// board, repo, branch or tag, and source. A source is a GitHub Actions workflow
// (its jobs are listed on the one issue), another App's check run, or a commit
// status context. Issues hold names, shas and links only, never log text,
// check output or a status description, because anyone whose commit got merged
// can write those.
import { and, eq, sql } from "drizzle-orm";
import { GITHUB_ACTOR } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import { type GitHubCheckRun, type GitHubStatus, outcomeOf } from "./ci-rollup.ts";
import { insertComment } from "./comments.ts";
import { type Database, transact } from "./db/index.ts";
import { boards, ciFailures, watchedRepos } from "./db/schema.ts";
import { type GitHubClient, GitHubError } from "./github.ts";
import { setIssueRepos } from "./issue-repos.ts";
import { firstColumn, getIssue, type Issue, insertIssue, isClosed, TITLE_MAX } from "./issues.ts";
import { createLabel, findLabel, labelIssue, updateLabel } from "./labels.ts";
import type { Notifier } from "./notifications.ts";
import { ciCheckIgnored } from "./watched-repos.ts";

export const CI_FAILURE_LABEL = "ci-failure";
/** How long after its push a tag's checks are followed. */
export const TAG_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Pages of 100 read per list at most; GitHub keeps 300 events. */
const MAX_PAGES = 10;
const MAX_EVENT_PAGES = 3;
const MAX_JOBS = 100;
const NAME_MAX = 100;

type RefKind = "branch" | "tag";
interface Ref {
  kind: RefKind;
  name: string;
}

/** A workflow run as GitHub returns it (the fields Ashlog reads; needs Actions read). */
interface GitHubWorkflowRun {
  id: number;
  name?: string | null;
  path?: string;
  workflow_id: number;
  check_suite_id: number;
  head_branch: string | null;
  status: string;
  conclusion: string | null;
  html_url: string;
}

/** A repository event (the fields Ashlog reads): tags come and go as create and delete events. */
interface GitHubEvent {
  type: string;
  created_at: string;
  payload: { ref?: string | null; ref_type?: string };
}

/** What one source says about one commit; a source still running is left out. */
interface SourceResult {
  /** The part of the dedup key after the repo and ref. */
  key: string;
  kind: "Workflow" | "Check" | "Status";
  name: string;
  url: string | null;
  failing: boolean;
  /** A workflow's failing jobs. */
  jobs: { name: string; url: string | null }[];
}

interface CommitReport {
  sha: string;
  author: string | null;
  results: SourceResult[];
}

/** The watched repo row whose board has CI reporting on for this repo, if any. */
function reporting(db: Database, repo: string) {
  return db
    .select({
      boardId: watchedRepos.boardId,
      boardKey: boards.key,
      repo: watchedRepos.repo,
      ciIgnore: watchedRepos.ciIgnore,
    })
    .from(watchedRepos)
    .innerJoin(boards, eq(boards.id, watchedRepos.boardId))
    .where(
      and(
        eq(sql`lower(${watchedRepos.repo})`, repo.toLowerCase()),
        eq(watchedRepos.reportCi, true),
      ),
    )
    .get();
}

/** Whether some board has CI reporting on for the repo. */
export const reportsCi = (db: Database, repo: string): boolean => reporting(db, repo) !== undefined;

const refPath = (ref: Ref) =>
  `${ref.kind === "branch" ? "heads" : "tags"}/${ref.name.split("/").map(encodeURIComponent).join("/")}`;

/** GitHub no longer has it: a tag deleted, or a branch with no commit yet. */
const isGone = (error: unknown) =>
  error instanceof GitHubError && [404, 409, 422].includes(error.githubStatus);

/** Reads CI for the repos of one poller, remembering which tags were pushed lately. */
export interface CiReporter {
  /**
   * Reads a repo's CI and files, comments on or leaves its CI failure issues.
   * `changed` counts the issues filed and comments added; `failed` holds the
   * parts that could not be read, which do not stop the rest.
   */
  report: (
    client: GitHubClient,
    repo: string,
    statusesOnly: boolean,
    now: Date,
  ) => Promise<{
    changed: number;
    pollInterval: number;
    failed: { what: string; error: unknown }[];
  }>;
  /** The commits and refs last read for a repo, whose held answers must be kept. */
  followed: (repo: string) => string[];
}

export function createCiReporter(db: Database, notifier?: Notifier): CiReporter {
  /** Per repo (lowercase), when each tag pushed in the window was pushed. */
  const pushedTags = new Map<string, Map<string, number>>();
  const followed = new Map<string, string[]>();

  async function report(
    client: GitHubClient,
    repo: string,
    statusesOnly: boolean,
    now: Date,
  ): ReturnType<CiReporter["report"]> {
    const failed: { what: string; error: unknown }[] = [];
    let pollInterval = 0;
    let changed = 0;

    async function get<T>(path: string): Promise<T> {
      const res = await client.get<T>(`/repos/${repo}${path}`);
      pollInterval = Math.max(pollInterval, Number(res.headers.get("x-poll-interval")) || 0);
      return res.data;
    }

    async function all<Page, Item>(path: string, pick: (page: Page) => Item[]): Promise<Item[]> {
      const items: Item[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const found = pick(await get<Page>(`${path}per_page=100&page=${page}`));
        items.push(...found);
        if (found.length < 100) break;
      }
      return items;
    }

    /** Tags pushed in the last 24 hours. Kept between polls, as a busy repo's events run out sooner. */
    async function recentTags(): Promise<string[]> {
      const since = now.getTime() - TAG_WINDOW_MS;
      const tags = pushedTags.get(repo.toLowerCase()) ?? new Map<string, number>();
      pushedTags.set(repo.toLowerCase(), tags);
      const events: GitHubEvent[] = [];
      for (let page = 1; page <= MAX_EVENT_PAGES; page++) {
        const found = await get<GitHubEvent[]>(`/events?per_page=100&page=${page}`);
        events.push(...found);
        const oldest = found.at(-1);
        if (found.length < 100 || (oldest && Date.parse(oldest.created_at) < since)) break;
      }
      // GitHub lists the newest first; replay them in the order they happened.
      for (const { type, created_at, payload } of events.reverse()) {
        if (payload.ref_type !== "tag" || !payload.ref) continue;
        if (type === "CreateEvent") tags.set(payload.ref, Date.parse(created_at));
        if (type === "DeleteEvent") tags.delete(payload.ref);
      }
      for (const [tag, pushed] of tags) if (pushed < since) tags.delete(tag);
      return [...tags.keys()];
    }

    async function readCommit(
      ref: Ref,
      branchSha: string | undefined,
      ignore: string[],
    ): Promise<CommitReport> {
      const statuses: GitHubStatus[] = [];
      let sha = "";
      // The status answer resolves the ref, so everything else is read at one commit.
      for (let page = 1; page <= MAX_PAGES; page++) {
        const at = sha || refPath(ref);
        const found = await get<{ sha: string; statuses: GitHubStatus[] }>(
          `/commits/${at}/status?per_page=100&page=${page}`,
        );
        sha ||= found.sha;
        statuses.push(...found.statuses);
        if (found.statuses.length < 100) break;
      }
      // Runs before their checks: a run seen finished has finished checks by then.
      let runs: GitHubWorkflowRun[] = [];
      if (!statusesOnly) {
        try {
          runs = await all(
            `/actions/runs?head_sha=${sha}&`,
            (page: { workflow_runs: GitHubWorkflowRun[] }) => page.workflow_runs,
          );
        } catch (error) {
          // An App made before it asked for Actions read: file the rest without workflows.
          failed.push({ what: `workflows on ${ref.kind} ${ref.name}`, error });
        }
      }
      const checkRuns = statusesOnly
        ? []
        : await all(
            `/commits/${sha}/check-runs?`,
            (page: { check_runs: GitHubCheckRun[] }) => page.check_runs,
          );
      const kept = checkRuns.filter((run) => !ciCheckIgnored(ignore, run.name));
      const results = workflowResults(ref, runs, checkRuns, kept);
      // Other Apps' checks and statuses belong to the commit, not to a ref, so a tag
      // on the branch head does not report the branch's failures a second time.
      if (ref.kind === "branch" || sha !== branchSha) {
        results.push(
          ...kept.filter((run) => run.app?.slug !== "github-actions").flatMap(checkResult),
          ...statuses.filter((s) => !ciCheckIgnored(ignore, s.context)).flatMap(statusResult),
        );
      }
      return { sha, author: null, results };
    }

    /** Who wrote the commit; null when the connection may not read it. */
    async function authorOf(sha: string): Promise<string | null> {
      if (statusesOnly) return null;
      const { check_suites } = await get<{
        check_suites: { head_commit?: { author?: { name?: string | null } | null } | null }[];
      }>(`/commits/${sha}/check-suites?per_page=1`);
      return check_suites[0]?.head_commit?.author?.name ?? null;
    }

    const watched = reporting(db, repo);
    if (!watched) return { changed, pollInterval, failed };
    const ignore = JSON.parse(watched.ciIgnore) as string[];
    const branch = (await get<{ default_branch: string }>("")).default_branch;
    let tags: string[] = [];
    try {
      tags = await recentTags();
    } catch (error) {
      failed.push({ what: "tags", error });
    }
    const refs: Ref[] = [
      { kind: "branch", name: branch },
      ...tags.map((name) => ({ kind: "tag" as const, name })),
    ];
    const read: string[] = [];
    let branchSha: string | undefined;
    for (const ref of refs) {
      read.push(refPath(ref));
      try {
        const commit = await readCommit(ref, branchSha, ignore);
        if (ref.kind === "branch") branchSha = commit.sha;
        read.push(commit.sha);
        if (needsWrite(db, watched.boardId, repo, ref, commit)) {
          commit.author = await authorOf(commit.sha);
          changed += record(db, repo, ref, commit, now, notifier);
        }
      } catch (error) {
        if (!isGone(error)) failed.push({ what: `${ref.kind} ${ref.name}`, error });
      }
    }
    followed.set(repo.toLowerCase(), read);
    client.forget(
      (path) =>
        path.startsWith(`/repos/${repo}/actions/runs?`) &&
        !read.some((sha) => path.includes(`head_sha=${sha}&`)),
    );
    return { changed, pollInterval, failed };
  }

  return { report, followed: (repo) => followed.get(repo.toLowerCase()) ?? [] };
}

/**
 * Each workflow's newest finished run on the ref. A skipped run did no work, so
 * it says nothing. A run whose checks are all ignored says nothing either; one
 * that failed without starting a job (a broken workflow file) fails with none.
 */
function workflowResults(
  ref: Ref,
  runs: GitHubWorkflowRun[],
  checkRuns: GitHubCheckRun[],
  kept: GitHubCheckRun[],
): SourceResult[] {
  const newest = new Map<number, GitHubWorkflowRun>();
  for (const run of runs) {
    // A commit can be on the branch and a tag; a run belongs to the ref that started it.
    if (run.head_branch !== ref.name) continue;
    if (run.status !== "completed" || run.conclusion === "skipped") continue;
    if ((newest.get(run.workflow_id)?.id ?? 0) < run.id) newest.set(run.workflow_id, run);
  }
  return [...newest.values()].flatMap((run) => {
    const inSuite = (check: GitHubCheckRun) => check.check_suite?.id === run.check_suite_id;
    const started = checkRuns.some(inSuite);
    const jobs = kept.filter(inSuite);
    if (started && jobs.length === 0) return [];
    // Being re-run right now: wait for the new result.
    if (jobs.some((job) => job.status !== "completed")) return [];
    const failing = jobs.filter((job) => outcomeOf(job.conclusion) === "failing");
    return {
      key: `workflow:${run.workflow_id}`,
      kind: "Workflow" as const,
      name: run.name || run.path || `workflow ${run.workflow_id}`,
      url: run.html_url,
      failing: started ? failing.length > 0 : outcomeOf(run.conclusion) === "failing",
      jobs: failing.map((job) => ({ name: job.name, url: job.html_url ?? null })),
    };
  });
}

/** Another App's check run: it has no workflow, so its name is its own source. */
function checkResult(run: GitHubCheckRun): SourceResult[] {
  const outcome = outcomeOf(run.status === "completed" ? run.conclusion : null);
  if (outcome === "pending" || run.conclusion === "skipped") return [];
  return [
    {
      key: `check:${run.app?.slug ?? ""}:${run.name}`,
      kind: "Check",
      name: run.name,
      url: run.html_url ?? null,
      failing: outcome === "failing",
      jobs: [],
    },
  ];
}

function statusResult(status: GitHubStatus): SourceResult[] {
  const outcome = outcomeOf(status.state);
  if (outcome === "pending") return [];
  return [
    {
      key: `status:${status.context}`,
      kind: "Status",
      name: status.context,
      url: status.target_url ?? null,
      failing: outcome === "failing",
      jobs: [],
    },
  ];
}

type Row = typeof ciFailures.$inferSelect;

function findRow(db: Database, boardId: number, repo: string, ref: Ref, source: string) {
  return db
    .select()
    .from(ciFailures)
    .where(
      and(
        eq(ciFailures.boardId, boardId),
        eq(ciFailures.repo, repo.toLowerCase()),
        eq(ciFailures.refKind, ref.kind),
        eq(ciFailures.ref, ref.name),
        eq(ciFailures.source, source),
      ),
    )
    .get();
}

/** Whether a result is news: a failure not yet reported at this commit, or a change to or from green. */
const isNews = (row: Row | undefined, sha: string, result: SourceResult): boolean =>
  result.failing ? !row || row.passing || row.failedSha !== sha : row !== undefined && !row.passing;

function needsWrite(
  db: Database,
  boardId: number,
  repo: string,
  ref: Ref,
  commit: CommitReport,
): boolean {
  return commit.results.some((r) => isNews(findRow(db, boardId, repo, ref, r.key), commit.sha, r));
}

/** Files or comments for one commit's results, all or nothing. Returns how many of either. */
function record(
  db: Database,
  repo: string,
  ref: Ref,
  commit: CommitReport,
  now: Date,
  notifier: Notifier | undefined,
): number {
  const at = now.toISOString();
  const opened: number[] = [];
  let comments = 0;
  transact(db, () => {
    // Read again: reporting may have been turned off or moved while GitHub answered.
    const watched = reporting(db, repo);
    if (!watched) return;
    for (const result of commit.results) {
      const row = findRow(db, watched.boardId, repo, ref, result.key);
      if (!isNews(row, commit.sha, result)) continue;
      const issue = row && getIssue(db, row.issueId);
      const open = issue !== undefined && !isClosed(issue) && issue.archivedAt === null;
      const comment = (text: string) => {
        if (!open) return;
        insertComment(db, GITHUB_ACTOR, issue, text, at);
        comments++;
      };
      const save = (set: Partial<Row>) =>
        row && db.update(ciFailures).set(set).where(eq(ciFailures.id, row.id)).run();

      if (!result.failing) {
        // One "passing again" per commit, even when a flaky check comes and goes.
        if (row?.passedSha !== commit.sha) {
          comment(`passing again at ${commitLink(repo, commit.sha)}`);
        }
        save({ passing: true, passedSha: commit.sha });
      } else if (row && open) {
        // A re-run that fails at a commit already reported adds nothing.
        if (row.failedSha !== commit.sha) comment(failureComment(repo, commit, result));
        save({ passing: false, failedSha: commit.sha });
      } else {
        const id = fileIssue(db, watched, ref, commit, result, issue, at, now);
        const values = { issueId: id, passing: false, failedSha: commit.sha, passedSha: null };
        if (row) save(values);
        else {
          db.insert(ciFailures)
            .values({
              boardId: watched.boardId,
              repo: repo.toLowerCase(),
              refKind: ref.kind,
              ref: ref.name,
              source: result.key,
              ...values,
            })
            .run();
        }
        opened.push(id);
      }
    }
  });
  for (const issueId of opened) notifier?.notify({ event: "ci_failure_reported", issueId });
  return opened.length + comments;
}

/** Opens the issue: a Needs triage Bug, labelled, on the repo, at the top of the first Todo column. */
function fileIssue(
  db: Database,
  watched: { boardKey: string; repo: string },
  ref: Ref,
  commit: CommitReport,
  result: SourceResult,
  previous: Issue | undefined,
  at: string,
  now: Date,
): number {
  const board = getBoardRow(db, watched.boardKey);
  const id = insertIssue(
    db,
    GITHUB_ACTOR,
    board,
    {
      type: "bug",
      title: issueTitle(watched.repo, ref, result),
      description: issueDescription(watched.repo, ref, commit, result, previous),
      columnId: firstColumn(db, board.id, "todo"),
    },
    null,
    at,
    "top",
  );
  setIssueRepos(db, GITHUB_ACTOR, getIssue(db, id), [watched.repo], at);
  const label = findLabel(db, board.id, CI_FAILURE_LABEL);
  if (!label) {
    const input = { name: CI_FAILURE_LABEL, color: "red" };
    createLabel(db, GITHUB_ACTOR, board.key, input, now);
  } else if (label.archivedAt !== null) {
    updateLabel(db, GITHUB_ACTOR, board.key, label.id, { archived: false }, now);
  }
  labelIssue(db, GITHUB_ACTOR, id, { label: CI_FAILURE_LABEL }, now);
  return id;
}

/** A name from GitHub on one line, cut to a sensible length. */
const plain = (name: string, max = NAME_MAX) => {
  const line = name.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};
/** The same name as Markdown code, which nothing in it can break out of. */
const code = (name: string) => `\`${plain(name).replaceAll("`", "'")}\``;

/** An http(s) address, normalized; null for anything else, as a status can name any target. */
function webUrl(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { protocol, href } = new URL(url);
  return protocol === "https:" || protocol === "http:"
    ? href.replace(/[<>]/g, encodeURIComponent)
    : null;
}

/** A Markdown link, or just its text without a usable address. */
function link(text: string, url: string | null): string {
  const to = webUrl(url);
  return to ? `[${text}](<${to}>)` : text;
}

const repoLink = (repo: string) => link(repo, `https://github.com/${repo}`);
const commitLink = (repo: string, sha: string) =>
  link(sha, `https://github.com/${repo}/commit/${sha}`);

function issueTitle(repo: string, ref: Ref, result: SourceResult): string {
  const title = `CI failing: ${plain(result.name)} on ${plain(ref.name)} (${repo})`;
  return title.length <= TITLE_MAX ? title : `${title.slice(0, TITLE_MAX - 1)}…`;
}

/** The facts of one failing commit, shared by the issue and its comments. */
function commitFacts(repo: string, commit: CommitReport, result: SourceResult): string[] {
  const jobs = result.jobs.slice(0, MAX_JOBS).map((j) => `  - ${link(code(j.name), j.url)}`);
  const more = result.jobs.length - jobs.length;
  return [
    `- Commit: ${commitLink(repo, commit.sha)}`,
    ...(commit.author ? [`- Author: ${code(commit.author)}`] : []),
    ...(webUrl(result.url) ? [`- Run: ${link("open the run", result.url)}`] : []),
    ...(jobs.length > 0 ? ["- Failing jobs:", ...jobs] : []),
    ...(more > 0 ? [`  - and ${more} more`] : []),
  ];
}

function issueDescription(
  repo: string,
  ref: Ref,
  commit: CommitReport,
  result: SourceResult,
  previous: Issue | undefined,
): string {
  return [
    `- Repo: ${repoLink(repo)}`,
    `- ${ref.kind === "branch" ? "Branch" : "Tag"}: ${code(ref.name)}`,
    `- ${result.kind}: ${code(result.name)}`,
    ...commitFacts(repo, commit, result),
    ...(previous
      ? [`- Failed before: [${previous.key}](/b/${previous.boardKey}/list?issue=${previous.key})`]
      : []),
  ].join("\n");
}

const failureComment = (repo: string, commit: CommitReport, result: SourceResult) =>
  ["Failing at a new commit.", "", ...commitFacts(repo, commit, result)].join("\n");
