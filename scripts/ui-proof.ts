// The rules of the UI proof workflow (ADR 0012, .github/workflows/ui-proof.yml).
// The workflow only calls this script; every decision lives here so it can be
// tested. Subcommands:
//
//   check                 fail when packages/web/ changed with no proof spec,
//                         unless the PR has the no-ui-proof label
//   specs                 print the proof specs the PR added or edited
//   media <report> <out>  copy each proof test's shots into <out>, turn its
//                         video into a short GIF, and write <out>/manifest.json
//   publish <media> <dir> copy <media> into <dir>/pr-<n>/<sha>/, dropping the
//                         PR's older folders (<dir> is a pr-media checkout)
//   comment <media>       create or update the PR's one proof comment
//   cleanup <dir>         remove the PR's folder from a pr-media checkout
//
// check, specs and comment read the pull request from GITHUB_EVENT_PATH and call
// the GitHub API with GITHUB_TOKEN.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const COMMENT_MARKER = "<!-- ashlog-ui-proof -->";
export const MEDIA_BRANCH = "pr-media";

/** One file of a pull request, as GET /pulls/{n}/files lists it. */
export interface ChangedFile {
  filename: string;
  status: string;
}

/** A proof spec is a `*.spec.ts` file anywhere under `proof/`. */
export function isProofSpec(path: string): boolean {
  return path.startsWith("proof/") && path.endsWith(".spec.ts");
}

/** The proof specs the PR added or edited (a removed spec cannot run). */
export function touchedSpecs(files: ChangedFile[]): string[] {
  return files
    .filter((f) => f.status !== "removed" && isProofSpec(f.filename))
    .map((f) => f.filename);
}

export interface ProofRequirement {
  ok: boolean;
  message: string;
}

/**
 * ADR 0012: a PR that changes packages/web/ must add or edit a proof spec,
 * unless the owner labelled it no-ui-proof.
 */
export function proofRequirement(files: ChangedFile[], labels: string[]): ProofRequirement {
  const web = files.filter((f) => f.filename.startsWith("packages/web/"));
  if (web.length === 0) return { ok: true, message: "No change under packages/web/." };
  const specs = touchedSpecs(files);
  if (specs.length > 0) return { ok: true, message: `Proof specs changed: ${specs.join(", ")}.` };
  if (labels.includes("no-ui-proof")) {
    return { ok: true, message: "packages/web/ changed with no proof spec; no-ui-proof is set." };
  }
  return {
    ok: false,
    message:
      `${web.length} file(s) under packages/web/ changed but no proof spec under proof/ was added ` +
      "or edited. Add or update a proof spec (docs/agents/build-loop.md), or, for a change with " +
      "nothing to show, the owner adds the no-ui-proof label.",
  };
}

/** One proof test's media, as the comment shows it. Paths are relative to the media folder. */
export interface ProofTest {
  file: string;
  title: string;
  status: string;
  shots: string[];
  gif: string | null;
}

export interface ProofManifest {
  tests: ProofTest[];
}

interface ReportAttachment {
  name: string;
  path?: string;
}
interface ReportResult {
  status: string;
  attachments: ReportAttachment[];
}
interface ReportSpec {
  title: string;
  file: string;
  tests: { projectName: string; results: ReportResult[] }[];
}
interface ReportSuite {
  specs?: ReportSpec[];
  suites?: ReportSuite[];
}

/** One entry per proof test in a Playwright JSON report: its last attempt's output folder. */
export function proofTestsInReport(
  report: ReportSuite,
): { file: string; title: string; status: string; dir: string | null }[] {
  const out: { file: string; title: string; status: string; dir: string | null }[] = [];
  const walk = (suite: ReportSuite, titles: string[]) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        if (test.projectName !== "proof") continue;
        const last = test.results.at(-1);
        const anyPath = last?.attachments.find((a) => a.path)?.path;
        out.push({
          file: spec.file,
          title: [...titles, spec.title].join(" › "),
          status: last?.status ?? "skipped",
          dir: anyPath ? dirname(anyPath) : null,
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, ...suiteTitle(child)]);
  };
  for (const top of (report as { suites?: ReportSuite[] }).suites ?? []) walk(top, []);
  return out;
}

function suiteTitle(suite: ReportSuite): string[] {
  const title = (suite as { title?: string }).title;
  return title ? [title] : [];
}

/**
 * The shots a proof spec named with shot(), in walk order. Playwright's own
 * end-of-test screenshot (test-finished-N.png) is shown only when the spec named none.
 */
export function pickShots(files: string[]): string[] {
  const pngs = files.filter((f) => f.endsWith(".png")).sort();
  const named = pngs.filter((f) => !/^test-(finished|failed)-\d+\.png$/.test(f));
  return named.length > 0 ? named : pngs;
}

/** A folder name that is safe in a path and a URL. */
export function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) || "test"
  );
}

/** ffmpeg arguments for a short GIF: the first 30 s at double speed, 8 fps, 720 px wide. */
export function gifArgs(video: string, gif: string): string[] {
  const filter =
    "setpts=0.5*PTS,fps=8,scale=720:-1:flags=lanczos,split[a][b];" +
    "[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer";
  return ["-y", "-loglevel", "error", "-t", "30", "-i", video, "-vf", filter, gif];
}

export interface CommentInput {
  manifest: ProofManifest;
  /** How the proof step ended: success, failure, or skipped when no spec was touched. */
  outcome: string;
  /** Base URL the media folder is served from, without a trailing slash. */
  baseUrl: string;
  sha: string;
  runUrl: string;
}

/** The body of the PR's one proof comment. */
export function commentBody({ manifest, baseUrl, sha, runUrl, outcome }: CommentInput): string {
  const short = sha.slice(0, 7);
  const lines = [COMMENT_MARKER, "## UI proof", ""];
  if (manifest.tests.length === 0 && outcome === "failure") {
    lines.push(`❌ The proof run failed on ${short} before any proof test ran. [Run](${runUrl})`);
    return lines.join("\n");
  }
  if (manifest.tests.length === 0) {
    lines.push(
      `No proof spec was added or edited in this PR as of ${short}, so there is nothing to show. ` +
        `[Run](${runUrl})`,
    );
    return lines.join("\n");
  }
  const passed = outcome === "success" && manifest.tests.every((t) => t.status === "passed");
  lines.push(
    passed
      ? `✅ Proof specs passed on ${short}.`
      : `❌ The proof run failed on ${short}; the shots below are whatever it got to.`,
    `The full video, HTML report and trace are artifacts of [the run](${runUrl}).`,
  );
  for (const test of manifest.tests) {
    const mark = test.status === "passed" ? "" : ` (${test.status})`;
    lines.push("", `### ${test.title}${mark}`, `\`${test.file}\``, "");
    if (test.gif) lines.push(`![walkthrough](${baseUrl}/${test.gif})`, "");
    for (const shot of test.shots) {
      const name = basename(shot, ".png");
      lines.push(`**${name}**`, "", `![${name}](${baseUrl}/${shot})`, "");
    }
  }
  return lines.join("\n").trimEnd();
}

// ---- The command line: everything below talks to the file system or GitHub.

interface PullRequestEvent {
  pull_request: { number: number; head: { sha: string }; labels: { name: string }[] };
}

function readEvent(): PullRequestEvent {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path) throw new Error("GITHUB_EVENT_PATH is not set");
  return JSON.parse(readFileSync(path, "utf8")) as PullRequestEvent;
}

async function github<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Every page of a list endpoint (100 a page). */
async function githubList<T>(path: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const items = await github<T[]>("GET", `${path}${sep}per_page=100&page=${page}`);
    all.push(...items);
    if (items.length < 100) return all;
  }
}

async function changedFiles(pr: number): Promise<ChangedFile[]> {
  return githubList<ChangedFile>(`/pulls/${pr}/files`);
}

function prFolder(pr: number): string {
  return `pr-${pr}`;
}

async function writeManifest(reportPath: string, outDir: string): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const report = existsSync(reportPath)
    ? (JSON.parse(readFileSync(reportPath, "utf8")) as ReportSuite)
    : {};
  const used = new Set<string>();
  const tests: ProofTest[] = [];
  for (const entry of proofTestsInReport(report)) {
    let name = slug(`${basename(entry.file, ".spec.ts")}-${entry.title}`);
    while (used.has(name)) name = `${name}-x`;
    used.add(name);
    const target = join(outDir, name);
    mkdirSync(target, { recursive: true });
    const files = entry.dir && existsSync(entry.dir) ? readdirSync(entry.dir) : [];
    const shots = pickShots(files).map((png) => {
      copyFileSync(join(entry.dir as string, png), join(target, png));
      return `${name}/${png}`;
    });
    let gif: string | null = null;
    if (entry.dir && files.includes("video.webm")) {
      try {
        execFileSync(
          "ffmpeg",
          gifArgs(join(entry.dir, "video.webm"), join(target, "walkthrough.gif")),
        );
        gif = `${name}/walkthrough.gif`;
      } catch (err) {
        console.error(`No GIF for ${entry.title}: ${String(err)}`);
      }
    }
    tests.push({ file: entry.file, title: entry.title, status: entry.status, shots, gif });
  }
  const manifest: ProofManifest = { tests };
  await writeFile(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${tests.length} proof test(s) in the manifest`);
}

function publish(mediaDir: string, checkout: string, pr: number, sha: string): void {
  const folder = join(checkout, prFolder(pr));
  rmSync(folder, { recursive: true, force: true });
  const target = join(folder, sha);
  mkdirSync(target, { recursive: true });
  const copy = (from: string, to: string) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        mkdirSync(join(to, entry.name), { recursive: true });
        copy(join(from, entry.name), join(to, entry.name));
      } else if (/\.(png|gif)$/.test(entry.name)) {
        copyFileSync(join(from, entry.name), join(to, entry.name));
      }
    }
  };
  copy(mediaDir, target);
}

async function upsertComment(mediaDir: string): Promise<void> {
  const event = readEvent();
  const pr = event.pull_request.number;
  const sha = event.pull_request.head.sha;
  const manifestPath = join(mediaDir, "manifest.json");
  const manifest: ProofManifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, "utf8")) as ProofManifest)
    : { tests: [] };
  const repo = process.env.GITHUB_REPOSITORY;
  const body = commentBody({
    manifest,
    baseUrl: `https://raw.githubusercontent.com/${repo}/${MEDIA_BRANCH}/${prFolder(pr)}/${sha}`,
    sha,
    runUrl: `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    outcome: process.env.PROOF_OUTCOME || "skipped",
  });
  const comments = await githubList<{ id: number; body?: string }>(`/issues/${pr}/comments`);
  const existing = comments.find((c) => c.body?.startsWith(COMMENT_MARKER));
  if (existing) {
    await github("PATCH", `/issues/comments/${existing.id}`, { body });
    console.log(`Updated proof comment ${existing.id}`);
  } else {
    const made = await github<{ id: number }>("POST", `/issues/${pr}/comments`, { body });
    console.log(`Created proof comment ${made.id}`);
  }
}

async function main(argv: string[]): Promise<void> {
  const [command, a, b] = argv;
  switch (command) {
    case "check": {
      const pr = readEvent().pull_request;
      // Labels come from the API, not the event: a re-run should see the labels as they are now.
      const labels = await github<{ name: string }[]>("GET", `/issues/${pr.number}/labels`);
      const result = proofRequirement(
        await changedFiles(pr.number),
        labels.map((l) => l.name),
      );
      console.log(result.message);
      if (!result.ok) process.exitCode = 1;
      return;
    }
    case "specs": {
      for (const spec of touchedSpecs(await changedFiles(readEvent().pull_request.number))) {
        console.log(spec);
      }
      return;
    }
    case "media":
      if (!a || !b) throw new Error("usage: media <report.json> <out-dir>");
      return writeManifest(a, b);
    case "publish": {
      if (!a || !b) throw new Error("usage: publish <media-dir> <pr-media-checkout>");
      const pr = readEvent().pull_request;
      return publish(a, b, pr.number, pr.head.sha);
    }
    case "comment":
      if (!a) throw new Error("usage: comment <media-dir>");
      return upsertComment(a);
    case "cleanup": {
      if (!a) throw new Error("usage: cleanup <pr-media-checkout>");
      rmSync(join(a, prFolder(readEvent().pull_request.number)), { recursive: true, force: true });
      return;
    }
    default:
      throw new Error(`unknown command: ${command ?? "(none)"}`);
  }
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
