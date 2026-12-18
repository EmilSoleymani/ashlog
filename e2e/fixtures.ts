// The e2e and proof fixtures (ADR 0012). Each Playwright worker starts a real
// Ashlog server on a temporary database, trades the setup code for a person
// token, and removes the database when the worker ends. Each test gets a
// signed-in page and a clean board seeded through the API.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type BrowserContext, test as base } from "@playwright/test";
import { type FakeGitHub, startFakeGitHub } from "../packages/core/src/github-fake.ts";

const CLI = fileURLToPath(new URL("../packages/cli/src/index.ts", import.meta.url));

/** A running server for one worker, with its person token. */
export interface Ashlog {
  url: string;
  token: string;
  /** Calls the API as the person; throws on any status that is not 2xx. */
  api: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
  /** Stops the server and starts it again on the same port and database. */
  restart: () => Promise<void>;
}

/** A clean board with one epic, two issues under it and one on its own. */
export interface SeededBoard {
  key: string;
  name: string;
  epic: string;
  /** Issue keys: the two under the epic first, then the loose one. */
  issues: string[];
  /** The board's Todo column, where the seeded issues sit (a create without a column lands in Backlog). */
  todo: number;
}

/** Starts the CLI on the worker's database and waits for its address (and setup code). */
async function spawnAshlog(dir: string, port: number, needsCode: boolean, githubUrl: string) {
  const child = spawn(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      CLI,
      "--port",
      String(port),
      "--db",
      join(dir, "e2e.db"),
    ],
    {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, ASHLOG_GITHUB_API_URL: githubUrl },
    },
  );
  let url: string | undefined;
  let code: string | undefined;
  const lines = createInterface({ input: child.stdout as NodeJS.ReadableStream });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Ashlog did not start within 30s")), 30_000);
    child.once("exit", (status) => reject(new Error(`Ashlog exited early (${status})`)));
    lines.on("line", (line) => {
      url ??= /Ashlog is running at (\S+)/.exec(line)?.[1];
      code ??= /"code":"([^"]+)"/.exec(line)?.[1];
      if (url && (code || !needsCode)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return { child, url: url as string, code };
}

async function stopAshlog(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await exited;
}

async function startAshlog(
  dir: string,
  githubUrl: string,
): Promise<{ stop: () => Promise<void>; ashlog: Ashlog }> {
  const started = await spawnAshlog(dir, 0, true, githubUrl);
  let { child } = started;
  const { url, code } = started;
  const base = url;
  const setup = await fetch(`${base}/setup/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!setup.ok) throw new Error(`Setup token: ${setup.status} ${await setup.text()}`);
  const { secret: token } = (await setup.json()) as { secret: string };
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  };
  const restart = async () => {
    await stopAshlog(child);
    ({ child } = await spawnAshlog(dir, Number(new URL(base).port), false, githubUrl));
  };
  return { stop: () => stopAshlog(child), ashlog: { url: base, token, api, restart } };
}

/**
 * Signs a browser context in as the person. With browser sign-in on the server
 * (`POST /session`) it gets the session cookie, as a person would; otherwise it
 * sends the token as a bearer header on every request.
 */
export async function signIn(context: BrowserContext, ashlog: Ashlog): Promise<void> {
  const res = await context.request.post(`${ashlog.url}/session`, {
    data: { token: ashlog.token },
    failOnStatusCode: false,
  });
  if (!res.ok()) await context.setExtraHTTPHeaders({ authorization: `Bearer ${ashlog.token}` });
}

let boardCount = 0;

/** Creates a board with a fresh key, an epic, two issues under it and one loose issue. */
export async function seedBoard(ashlog: Ashlog): Promise<SeededBoard> {
  boardCount += 1;
  const key = `E${boardCount}`;
  const name = `E2E board ${boardCount}`;
  await ashlog.api("POST", "/boards", { key, name });
  // Seeded issues sit in Todo, where agents can claim them; a create without a
  // column would start in Backlog.
  const { columns } = await ashlog.api<{ columns: { id: number; category: string }[] }>(
    "GET",
    `/boards/${key}/columns`,
  );
  const columnId = columns.find((c) => c.category === "todo")?.id ?? 0;
  const create = (body: object) =>
    ashlog
      .api<{ key: string }>("POST", `/boards/${key}/issues`, { ...body, columnId })
      .then((i) => i.key);
  const epic = await create({ type: "epic", title: "Sign-in flow" });
  const issues = [
    await create({ type: "story", title: "Sign in with a token", parent: epic }),
    await create({ type: "task", title: "Remember the session", parent: epic }),
    await create({ type: "bug", title: "Footer overlaps on small screens" }),
  ];
  return { key, name, epic, issues, todo: columnId };
}

/** A live run of an agent, started through the API with its own agent token. */
export interface AgentRun {
  id: number;
  /** Calls the API as the agent, carrying the run; throws on any status that is not 2xx. */
  api: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
}

/**
 * Starts a run for the named agent (made on first use) with a fresh agent token.
 * Pass `claim` to have the run claim the next pickable issue on that board.
 */
export async function startRun(
  ashlog: Ashlog,
  agent: string,
  options: { model?: string; claim?: string } = {},
): Promise<AgentRun> {
  const { secret } = await ashlog.api<{ secret: string }>("POST", "/tokens", {
    kind: "agent",
    name: `${agent} e2e`,
    agent,
  });
  let runId: number | undefined;
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${ashlog.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        ...(runId === undefined ? {} : { "ashlog-run": String(runId) }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  const run = await api<{ id: number }>("POST", "/runs", {
    harness: "claude-code",
    host: "e2e",
    sessionLink: `https://example.com/sessions/${agent}`,
    ...(options.model ? { model: options.model } : {}),
  });
  runId = run.id;
  if (options.claim) await api("POST", "/runs/claim-next", { boards: [options.claim] });
  return { id: run.id, api };
}

export const test = base.extend<{ board: SeededBoard }, { ashlog: Ashlog; github: FakeGitHub }>({
  // The worker's fake GitHub; its server reaches it through ASHLOG_GITHUB_API_URL.
  github: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright needs the destructuring.
    async ({}, use) => {
      const github = await startFakeGitHub();
      try {
        await use(github);
      } finally {
        await github.close();
      }
    },
    { scope: "worker" },
  ],
  ashlog: [
    async ({ github }, use) => {
      const dir = mkdtempSync(join(tmpdir(), "ashlog-e2e-"));
      const { stop, ashlog } = await startAshlog(dir, github.url);
      try {
        await use(ashlog);
      } finally {
        await stop();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
  baseURL: async ({ ashlog }, use) => use(ashlog.url),
  context: async ({ context, ashlog }, use) => {
    await signIn(context, ashlog);
    await use(context);
  },
  board: async ({ ashlog }, use) => use(await seedBoard(ashlog)),
});

export { expect } from "@playwright/test";

/** A question as an asker sends it: 2-4 options, the recommended one and why. */
export interface AskedQuestion {
  question: string;
  options: { label: string; consequence: string }[];
  recommended: string;
  reason: string;
  context?: string;
}

/**
 * Has an agent run claim `issue` (made the only Ready for agent issue on its
 * board first) and hand it back with questions, as an agent asks (ADR 0004).
 */
export async function askAsAgent(
  ashlog: Ashlog,
  agent: string,
  board: string,
  issue: string,
  questions: AskedQuestion[],
): Promise<AgentRun> {
  await ashlog.api("PATCH", `/issues/${issue}`, { readiness: "ready_for_agent" });
  const run = await startRun(ashlog, agent, { claim: board });
  await run.api("POST", "/runs/hand-back", {
    outcome: "needs_person",
    summary: "Needs a decision before going on.",
    questions,
  });
  return run;
}
