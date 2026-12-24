// The stage of the demo (#241): a real Ashlog on a temporary database, with a
// seeded board that watches one repo of the fake GitHub, so nothing reaches
// github.com. What GitHub would do here (pull requests, CI, reviews, merges)
// happens in the fake and reaches Ashlog as signed webhook deliveries. Setting
// up and answering use the HTTP API as the person; agents.ts has the agents.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IssueDetail } from "@ashlog/core";
import { type FakeGitHub, startFakeGitHub } from "@ashlog/core/github-fake";
import { startServer } from "../../src/index.ts";
import { BOARD, ISSUES } from "./script.ts";

const OWNER = "ashlog-demo";
export const REPO = `${OWNER}/lantern`;
const REVIEWER = "demo-reviewer";
/** How long Ashlog may take to show what a delivery told it. */
const SHOWN_WITHIN_MS = 20_000;

export type Api = <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;

export interface Stage {
  /** Where Ashlog runs. */
  url: string;
  /** A full-access person token to sign in with. */
  token: string;
  /** The folder of the temporary database; `close` removes it. */
  dir: string;
  api: Api;
  issue: (key: string) => Promise<IssueDetail>;
  github: DemoGitHub;
  close: () => Promise<void>;
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function apiAs(url: string, token: string): Api {
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
}

/** Sets the stage: everything the story starts from, with no agent run yet. */
export async function setStage(port: number): Promise<Stage> {
  const dir = mkdtempSync(join(tmpdir(), "ashlog-demo-"));
  const undo: (() => Promise<void> | void)[] = [
    () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  ];
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      // Last opened, first closed; the folder goes even when something fails to close.
      for (const step of undo.reverse()) await Promise.resolve(step()).catch(() => undefined);
    })();
    return closing;
  };
  try {
    const fake = await startFakeGitHub();
    undo.push(() => fake.close());
    const server = await startServer({
      port,
      hostname: "127.0.0.1",
      dbPath: join(dir, "demo.db"),
      // Nothing of the person's own ASHLOG_* settings reaches the demo.
      env: { ASHLOG_GITHUB_API_URL: fake.url },
    });
    undo.push(() => server.close());
    const { url } = server;
    const { secret: token } = await apiAs(url, "")<{ secret: string }>("POST", "/setup/token", {
      code: server.setupCode,
    });
    const api = apiAs(url, token);
    const issue = (key: string) => api<IssueDetail>("GET", `/issues/${key}`);
    await seedBoard(api);
    const webhookSecret = await connect(api, url, fake);
    const github = new DemoGitHub(fake, url, webhookSecret, issue);
    return { url, token, dir, api, issue, github, close };
  } catch (err) {
    await close();
    throw err;
  }
}

async function seedBoard(api: Api): Promise<void> {
  await api("POST", "/boards", BOARD);
  const { columns } = await api<{ columns: { id: number; name: string }[] }>(
    "GET",
    `/boards/${BOARD.key}/columns`,
  );
  const issues = ISSUES.map(({ starts, readiness, modelTier, ...issue }) => ({
    ...issue,
    columnId: columns.find((c) => c.name === starts)?.id,
  }));
  const { created } = await api<{ created: { key: string }[] }>(
    "POST",
    `/boards/${BOARD.key}/issues/bulk`,
    { issues },
  );
  for (const [i, { key }] of created.entries()) {
    const { readiness, modelTier } = ISSUES[i] ?? {};
    if (readiness || modelTier) await api("PATCH", `/issues/${key}`, { readiness, modelTier });
  }
}

/** Connects a GitHub App made in the fake, with webhooks on, and has the board watch the repo. */
async function connect(api: Api, url: string, fake: FakeGitHub): Promise<string> {
  fake.login = OWNER;
  fake.addRepo(REPO);
  const { state, postUrl, manifest } = await api<{
    state: string;
    postUrl: string;
    manifest: unknown;
  }>("POST", "/github/app-manifests", { origin: url });
  const made = await fetch(postUrl, {
    method: "POST",
    body: new URLSearchParams({ manifest: JSON.stringify(manifest) }),
    redirect: "manual",
  });
  const code = new URL(made.headers.get("location") ?? "").searchParams.get("code");
  const { id, app } = await api<{ id: number; app: { installUrl: string } }>(
    "POST",
    `/github/app-manifests/${state}/conversion`,
    { code },
  );
  await fetch(app.installUrl, { redirect: "manual" });
  await api("POST", `/github/connections/${id}/check-install`);
  await api("POST", `/boards/${BOARD.key}/repos`, { repo: REPO });
  // Deliveries go straight to the server; the public URL is only shown in Settings.
  const { secret } = await api<{ secret: string }>("PUT", `/github/connections/${id}/webhooks`, {
    publicUrl: "https://ashlog.example.com",
  });
  return secret;
}

interface Pull {
  number: number;
  /** The issue its branch and title name. */
  key: string;
  url: string;
  sha: string;
  /** The pull request as the fake serves it; changed in place. */
  json: Record<string, unknown>;
}

/** What happens on GitHub. Each step resolves once Ashlog shows it. */
export class DemoGitHub {
  readonly #fake: FakeGitHub;
  readonly #url: string;
  readonly #secret: string;
  readonly #issue: Stage["issue"];
  readonly #pulls: Pull[] = [];
  #deliveries = 0;

  constructor(fake: FakeGitHub, url: string, secret: string, issue: Stage["issue"]) {
    this.#fake = fake;
    this.#url = url;
    this.#secret = secret;
    this.#issue = issue;
  }

  /** An agent opens a pull request as the agent protocol asks: key in branch and title, run in the body. */
  async open(key: string, title: string, runId: number): Promise<Pull> {
    const number = this.#pulls.length + 1;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const sha = `c0de${number}a`;
    const url = `https://github.com/${REPO}/pull/${number}`;
    const json = this.#fake.addPull(REPO, {
      number,
      html_url: url,
      title: `${key} ${title}`,
      body: `${title}.\n\nAshlog-Run: ${runId}`,
      head: { ref: `${key}-${slug}`, sha },
      user: { login: OWNER },
      created_at: new Date().toISOString(),
    });
    const pull: Pull = { number, key, url, sha, json };
    this.#pulls.push(pull);
    this.#ci(pull, "in_progress");
    await this.#tell(pull, "opened", (p) => p.state === "open" && p.ci?.state === "pending");
    return pull;
  }

  async passCi(pull: Pull): Promise<void> {
    this.#ci(pull, "completed");
    await this.#tell(pull, "synchronize", (p) => p.ci?.state === "passing");
  }

  /** A reviewer asks for changes, which makes the issue need rework (ADR 0007). */
  async requestChanges(pull: Pull, body: string): Promise<void> {
    this.#review(pull, "CHANGES_REQUESTED", body);
    await this.#tell(pull, "submitted", (_, issue) => issue.needsRework);
  }

  async approve(pull: Pull): Promise<void> {
    this.#review(pull, "APPROVED", "Reads well now.");
    await this.#tell(pull, "submitted", (p) => p.reviewDecision === "approved");
  }

  /** An agent pushes a new commit to its pull request; CI starts over. */
  async push(pull: Pull): Promise<void> {
    pull.sha = `${pull.sha}b`;
    pull.json.head = { ...(pull.json.head as object), sha: pull.sha };
    this.#ci(pull, "in_progress");
    await this.#tell(pull, "synchronize", (p) => p.headSha === pull.sha && p.ci !== null);
  }

  /** Merges it, and Ashlog moves its issue from In review to Done (done on merge). */
  async merge(pull: Pull): Promise<void> {
    const at = new Date().toISOString();
    Object.assign(pull.json, { state: "closed", merged_at: at, closed_at: at });
    await this.#tell(pull, "closed", (_, issue) => issue.statusCategory === "done");
  }

  #ci(pull: Pull, status: "in_progress" | "completed"): void {
    const conclusion = status === "completed" ? "success" : null;
    // One check run per commit, so the finished one replaces the one in progress.
    this.#fake.addCheckRun(REPO, pull.sha, {
      id: `ci-${pull.sha}`,
      name: "test",
      status,
      conclusion,
    });
  }

  #review(pull: Pull, state: string, body: string): void {
    this.#fake.addReview(REPO, pull.number, {
      state,
      body,
      user: { login: REVIEWER },
      html_url: `${pull.url}#pullrequestreview-${++this.#deliveries}`,
      submitted_at: new Date().toISOString(),
    });
  }

  /** Delivers a webhook about the pull request and waits until Ashlog shows what it says. */
  async #tell(
    pull: Pull,
    action: string,
    shown: (pull: IssueDetail["linkedPullRequests"][number], issue: IssueDetail) => boolean,
  ): Promise<void> {
    // Numbered, because Ashlog drops a body it already took as a replay.
    const payload = {
      action,
      delivery: ++this.#deliveries,
      repository: { full_name: REPO },
      pull_request: { number: pull.number },
    };
    const { body, headers } = this.#fake.delivery("pull_request", payload, this.#secret);
    const res = await fetch(`${this.#url}/github/webhooks`, { method: "POST", body, headers });
    if (!res.ok) throw new Error(`Webhook delivery: ${res.status} ${await res.text()}`);
    for (const until = Date.now() + SHOWN_WITHIN_MS; Date.now() < until; await sleep(25)) {
      const issue = await this.#issue(pull.key);
      const linked = issue.linkedPullRequests.find((p) => p.number === pull.number);
      if (linked && shown(linked, issue)) return;
    }
    throw new Error(
      `Ashlog did not show "${action}" of pull request ${pull.number} on ${pull.key} in time. ` +
        "Did someone move the issue?",
    );
  }
}
