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

const CLI = fileURLToPath(new URL("../packages/cli/src/index.ts", import.meta.url));

/** A running server for one worker, with its person token. */
export interface Ashlog {
  url: string;
  token: string;
  /** Calls the API as the person; throws on any status that is not 2xx. */
  api: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
}

/** A clean board with one epic, two issues under it and one on its own. */
export interface SeededBoard {
  key: string;
  name: string;
  epic: string;
  /** Issue keys: the two under the epic first, then the loose one. */
  issues: string[];
}

async function startAshlog(dir: string): Promise<{ child: ChildProcess; ashlog: Ashlog }> {
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", CLI, "--port", "0", "--db", join(dir, "e2e.db")],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let url: string | undefined;
  let code: string | undefined;
  const lines = createInterface({ input: child.stdout as NodeJS.ReadableStream });
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Ashlog did not start within 30s")), 30_000);
    child.once("exit", (status) => reject(new Error(`Ashlog exited early (${status})`)));
    lines.on("line", (line) => {
      url ??= /Ashlog is running at (\S+)/.exec(line)?.[1];
      code ??= /"code":"([^"]+)"/.exec(line)?.[1];
      if (url && code) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  await ready;
  const base = url as string;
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
  return { child, ashlog: { url: base, token, api } };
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
  const create = (body: object) =>
    ashlog.api<{ key: string }>("POST", `/boards/${key}/issues`, body).then((i) => i.key);
  const epic = await create({ type: "epic", title: "Sign-in flow" });
  const issues = [
    await create({ type: "story", title: "Sign in with a token", parent: epic }),
    await create({ type: "task", title: "Remember the session", parent: epic }),
    await create({ type: "bug", title: "Footer overlaps on small screens" }),
  ];
  return { key, name, epic, issues };
}

export const test = base.extend<{ board: SeededBoard }, { ashlog: Ashlog }>({
  ashlog: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright needs the destructuring.
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), "ashlog-e2e-"));
      const { child, ashlog } = await startAshlog(dir);
      try {
        await use(ashlog);
      } finally {
        if (child.exitCode === null) {
          const exited = new Promise((resolve) => child.once("exit", resolve));
          child.kill("SIGTERM");
          await exited;
        }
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
