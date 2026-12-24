import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { githubAppManifests, githubConnections } from "./db/schema.ts";
import type { GitHubAppManifest } from "./github-apps.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";
import {
  type Actor,
  AshlogError,
  checkGitHubAppInstall,
  convertGitHubApp,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  type GitHubConnectionContext,
  githubWebUrl,
  installationToken,
  listGitHubConnections,
  replaceGitHubConnectionToken,
  startGitHubApp,
} from "./index.ts";

const person = DEFAULT_PERSON;
const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
const ORIGIN = "http://127.0.0.1:3000";

let github: FakeGitHub;
beforeAll(async () => {
  github = await startFakeGitHub();
  github.addRepo("octo/game");
  github.addRepo("octo/ashlog");
  github.addRepo("studio/engine");
});
afterAll(() => github.close());

function setup() {
  const db = createTestDatabase();
  const ctx: GitHubConnectionContext = { box: ephemeralSecretBox(), apiUrl: github.url };
  return { db, ctx };
}

/** What the person's browser does on GitHub: post the manifest, click Create, come back. */
async function createOnGitHub(started: GitHubAppManifest) {
  const res = await fetch(started.postUrl, {
    method: "POST",
    body: new URLSearchParams({ manifest: JSON.stringify(started.manifest) }),
    redirect: "manual",
  });
  const back = new URL(res.headers.get("location") ?? "");
  return { back, code: back.searchParams.get("code") ?? "", state: back.searchParams.get("state") };
}

/** The person installs the App on GitHub; it reaches every repo of its owner. */
async function installOnGitHub(installUrl: string) {
  const res = await fetch(installUrl, { redirect: "manual" });
  return new URL(res.headers.get("location") ?? "");
}

async function codeOf(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
}

describe("GitHub App connections", () => {
  it("runs the manifest flow end to end: create, convert, install, token, repos", async () => {
    const { db, ctx } = setup();
    const started = startGitHubApp(db, ctx, person, { origin: `${ORIGIN}/` });
    expect(started.postUrl).toBe(`${github.url}/settings/apps/new?state=${started.state}`);
    expect(started.manifest).toMatchObject({
      url: ORIGIN,
      redirect_url: `${ORIGIN}/settings/github-app`,
      setup_url: `${ORIGIN}/settings/github-app`,
      public: false,
      hook_attributes: { active: false },
      default_permissions: {
        metadata: "read",
        pull_requests: "read",
        checks: "read",
        actions: "read",
        statuses: "read",
        issues: "read",
      },
    });

    const { back, code, state } = await createOnGitHub(started);
    expect(back.origin + back.pathname).toBe(`${ORIGIN}/settings/github-app`);
    expect(state).toBe(started.state);
    const created = await convertGitHubApp(db, ctx, person, started.state, { code });
    expect(created).toMatchObject({
      kind: "app",
      account: "octo",
      tokenType: null,
      token: null,
      repos: [],
      app: { installed: false },
      warnings: [{ code: "not_installed" }],
    });
    expect(created.app?.installUrl).toBe(`${created.app?.url}/installations/new`);
    // Checking before the install changes nothing.
    expect((await checkGitHubAppInstall(db, ctx, person, created.id)).app?.installed).toBe(false);

    const setupBack = await installOnGitHub(created.app?.installUrl ?? "");
    expect(setupBack.pathname).toBe("/settings/github-app");
    expect(setupBack.searchParams.get("installation_id")).toMatch(/^\d+$/);
    const installed = await checkGitHubAppInstall(db, ctx, person, created.id);
    expect(installed).toMatchObject({
      account: "octo",
      repos: ["octo/game", "octo/ashlog"],
      app: { installed: true },
      warnings: [],
    });
    expect(listGitHubConnections(db, person)).toEqual([installed]);
  });

  it("creates the App in an organization and works on a LAN address", async () => {
    const { db, ctx } = setup();
    const started = startGitHubApp(db, ctx, person, {
      origin: "http://192.168.1.20:3000",
      organization: "studio",
    });
    expect(started.postUrl).toContain("/organizations/studio/settings/apps/new?state=");
    expect(started.manifest.redirect_url).toBe("http://192.168.1.20:3000/settings/github-app");
    const { code } = await createOnGitHub(started);
    const created = await convertGitHubApp(db, ctx, person, started.state, { code });
    expect(created.account).toBe("studio");
    await installOnGitHub(created.app?.installUrl ?? "");
    expect((await checkGitHubAppInstall(db, ctx, person, created.id)).repos).toEqual([
      "studio/engine",
    ]);
  });

  it("seals the private key and webhook secret and never returns them", async () => {
    const { db, ctx } = setup();
    const started = startGitHubApp(db, ctx, person, { origin: ORIGIN });
    const { code } = await createOnGitHub(started);
    const created = await convertGitHubApp(db, ctx, person, started.state, { code });
    const app = github.apps.get(created.app?.id ?? 0);
    const secrets = [app?.pem ?? "", app?.webhookSecret ?? ""];
    const stored = JSON.stringify(db.select().from(githubConnections).all());
    const returned = JSON.stringify(listGitHubConnections(db, person));
    for (const secret of secrets) {
      expect(secret).not.toBe("");
      expect(stored).not.toContain(secret);
      expect(returned).not.toContain(secret);
    }
    expect(ctx.box.open(db.select().from(githubConnections).get()?.keyBox ?? "")).toBe(app?.pem);
  });

  it("refuses an expired, reused or unknown setup and leaves no connection", async () => {
    const { db, ctx } = setup();
    const t0 = new Date("2027-01-01T00:00:00Z");
    const late = startGitHubApp(db, ctx, person, { origin: ORIGIN }, t0);
    const { code: lateCode } = await createOnGitHub(late);
    const after = new Date(t0.getTime() + 61 * 60 * 1000);
    expect(
      await codeOf(() => convertGitHubApp(db, ctx, person, late.state, { code: lateCode }, after)),
    ).toBe("github_app_refused");

    const started = startGitHubApp(db, ctx, person, { origin: ORIGIN });
    const { code } = await createOnGitHub(started);
    await convertGitHubApp(db, ctx, person, started.state, { code });
    // The same link again: our state is spent.
    expect(await codeOf(() => convertGitHubApp(db, ctx, person, started.state, { code }))).toBe(
      "github_app_refused",
    );
    // A fresh state with a spent code: GitHub refuses it.
    const again = startGitHubApp(db, ctx, person, { origin: ORIGIN });
    expect(await codeOf(() => convertGitHubApp(db, ctx, person, again.state, { code }))).toBe(
      "github_app_refused",
    );
    expect(await codeOf(() => convertGitHubApp(db, ctx, person, "nope", { code }))).toBe(
      "github_app_refused",
    );
    expect(listGitHubConnections(db, person)).toHaveLength(1);
    // The refused state can still be used with a good code, within the hour.
    const { code: fresh } = await createOnGitHub(again);
    await convertGitHubApp(db, ctx, person, again.state, { code: fresh });
    expect(listGitHubConnections(db, person)).toHaveLength(2);
  });

  it("drops expired states when a new one starts", () => {
    const { db, ctx } = setup();
    const t0 = new Date("2027-01-01T00:00:00Z");
    startGitHubApp(db, ctx, person, { origin: ORIGIN }, t0);
    startGitHubApp(db, ctx, person, { origin: ORIGIN }, new Date(t0.getTime() + 2 * 3600_000));
    expect(db.select().from(githubAppManifests).all()).toHaveLength(1);
  });

  it("caches installation tokens until shortly before expiry", async () => {
    const { db, ctx } = setup();
    const started = startGitHubApp(db, ctx, person, { origin: ORIGIN });
    const { code } = await createOnGitHub(started);
    const created = await convertGitHubApp(db, ctx, person, started.state, { code });
    expect(await codeOf(() => installationToken(db, ctx, created.id))).toBe("github_app_refused");
    await installOnGitHub(created.app?.installUrl ?? "");
    await checkGitHubAppInstall(db, ctx, person, created.id);

    const posts = () =>
      github.requests.filter((r) => r.method === "POST" && r.path.endsWith("/access_tokens"))
        .length;
    const before = posts();
    const now = new Date();
    const first = await installationToken(db, ctx, created.id, now);
    expect(first).toMatch(/^ghs_/);
    expect(
      await installationToken(db, ctx, created.id, new Date(now.getTime() + 50 * 60_000)),
    ).toBe(first);
    expect(posts()).toBe(before);
    const later = await installationToken(
      db,
      ctx,
      created.id,
      new Date(now.getTime() + 56 * 60_000),
    );
    expect(later).not.toBe(first);
    expect(posts()).toBe(before + 1);
  });

  it("is for people only, and token rules stay apart from Apps", async () => {
    const { db, ctx } = setup();
    expect(await codeOf(() => startGitHubApp(db, ctx, agent, { origin: ORIGIN }))).toBe(
      "person_only",
    );
    expect(await codeOf(() => startGitHubApp(db, ctx, person, { origin: "ftp://x" }))).toBe(
      "validation_failed",
    );
    expect(
      await codeOf(() => startGitHubApp(db, ctx, person, { origin: `${ORIGIN}/settings` })),
    ).toBe("validation_failed");
    const started = startGitHubApp(db, ctx, person, { origin: ORIGIN });
    const { code } = await createOnGitHub(started);
    const created = await convertGitHubApp(db, ctx, person, started.state, { code });
    expect(
      await codeOf(() =>
        replaceGitHubConnectionToken(db, ctx, person, created.id, { token: "ghp_x" }),
      ),
    ).toBe("github_token_refused");
    expect(await codeOf(() => checkGitHubAppInstall(db, ctx, agent, created.id))).toBe(
      "person_only",
    );
  });

  it("maps API addresses to GitHub's web address", () => {
    expect(githubWebUrl("https://api.github.com")).toBe("https://github.com");
    expect(githubWebUrl("https://ghe.example.com/api/v3")).toBe("https://ghe.example.com");
    expect(githubWebUrl("http://127.0.0.1:5000/")).toBe("http://127.0.0.1:5000");
  });
});
