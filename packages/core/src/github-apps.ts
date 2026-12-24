// GitHub App connections made with the manifest flow (ADR 0006, research
// docs/research/github-integration.md). Ashlog hands the person's browser a
// read-only App manifest to post to GitHub; GitHub sends the browser back to
// Ashlog's web UI with a code and our `state`, and Ashlog trades the code for
// the App's id, private key and webhook secret, which are sealed at once.
// Once the App is installed, a JWT signed with the key buys 1-hour
// installation tokens, which are cached and refreshed here.
import { createSign, randomBytes } from "node:crypto";
import { eq, lt } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "./actors.ts";
import { type Database, transact } from "./db/index.ts";
import { githubAppManifests, githubConnections } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";
import { createGitHubClient, GitHubError, githubApiUrl } from "./github.ts";
import {
  GITHUB_WEBHOOK_PATH,
  type GitHubConnection,
  type GitHubConnectionContext,
  getRow,
  type Row,
  requirePerson,
  toConnection,
} from "./github-connections.ts";
import { parse } from "./issues.ts";

/** GitHub's manifest codes last an hour; our state lasts as long. */
export const MANIFEST_TTL_MS = 60 * 60 * 1000;
/** An installation token is replaced this long before it expires. */
export const TOKEN_REFRESH_MS = 5 * 60 * 1000;
/**
 * What every Ashlog App asks for at first: read only (ADR 0006); write-back needs
 * more. Actions is there for the name of a failing workflow, which checks do not
 * carry (ADR 0016).
 */
export const GITHUB_APP_PERMISSIONS = {
  metadata: "read",
  pull_requests: "read",
  checks: "read",
  actions: "read",
  statuses: "read",
  issues: "read",
} as const;
const MAX_REPO_PAGES = 10;
/** The SPA page GitHub sends the browser back to, after creating and after installing. */
export const GITHUB_APP_RETURN_PATH = "/settings/github-app";

const refused = (message: string, hint: string) =>
  new AshlogError("github_app_refused", message, hint);

const START_HINT =
  "Send origin (the web UI's address, such as http://127.0.0.1:3000) and, for an " +
  "organization, its login as organization.";

export const StartGitHubAppSchema = z.object({
  /** The address the person's browser has Ashlog at; GitHub sends it back there. Loopback and LAN work. */
  origin: z
    .string()
    .trim()
    .refine((v) => /^https?:\/\/[^/]+\/?$/.test(v), "must be http(s)://host[:port]"),
  /** The organization to create the App in; left out, the person's own account. */
  organization: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, "must be a GitHub organization login")
    .nullish(),
});
export type StartGitHubAppInput = z.input<typeof StartGitHubAppSchema>;

export const GitHubAppManifestSchema = z.object({
  /** Our side of the round trip; GitHub hands it back with the code. */
  state: z.string(),
  /** Where the browser posts the manifest, as the form field `manifest` (JSON). */
  postUrl: z.string(),
  manifest: z.record(z.string(), z.unknown()),
  expiresAt: z.string(),
});
export type GitHubAppManifest = z.infer<typeof GitHubAppManifestSchema>;

export const ConvertGitHubAppSchema = z.object({ code: z.string().trim().min(1) });
export type ConvertGitHubAppInput = z.input<typeof ConvertGitHubAppSchema>;

/** GitHub's web address for an API address: github.com, or the same host without /api/v3. */
export function githubWebUrl(apiUrl: string): string {
  const url = apiUrl.replace(/\/+$/, "");
  if (url === "https://api.github.com") return "https://github.com";
  return url.replace(/\/api\/v3$/, "");
}

const apiUrlOf = (ctx: GitHubConnectionContext) =>
  ctx.apiUrl ?? githubApiUrl(ctx.env ?? process.env);

const client = (ctx: GitHubConnectionContext, credential: string) =>
  createGitHubClient({
    credential,
    baseUrl: apiUrlOf(ctx),
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
  });

/**
 * Starts the manifest flow: a pending state and the read-only manifest for the
 * browser to post to GitHub. People only.
 */
export function startGitHubApp(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  input: StartGitHubAppInput,
  now = new Date(),
): GitHubAppManifest {
  requirePerson(actor);
  const fields = parse(StartGitHubAppSchema, input, START_HINT);
  const origin = new URL(fields.origin).origin;
  const back = `${origin}${GITHUB_APP_RETURN_PATH}`;
  const state = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + MANIFEST_TTL_MS).toISOString();
  const organization = fields.organization ?? null;
  // Stale states are dropped as new ones are made.
  db.delete(githubAppManifests).where(lt(githubAppManifests.expiresAt, now.toISOString())).run();
  db.insert(githubAppManifests)
    .values({ state, organization, createdAt: now.toISOString(), expiresAt })
    .run();
  const page = organization
    ? `/organizations/${encodeURIComponent(organization)}/settings/apps/new`
    : "/settings/apps/new";
  return {
    state,
    postUrl: `${githubWebUrl(apiUrlOf(ctx))}${page}?state=${state}`,
    manifest: {
      // App names are unique on GitHub; the person may rename it on GitHub's form.
      name: `Ashlog ${randomBytes(3).toString("hex")}`,
      url: origin,
      description: "Reads pull requests and CI for a self-hosted Ashlog. Read only.",
      redirect_url: back,
      setup_url: back,
      public: false,
      // Webhooks come later, from a public URL a person supplies (github-webhooks.ts).
      hook_attributes: { url: `${origin}${GITHUB_WEBHOOK_PATH}`, active: false },
      default_permissions: GITHUB_APP_PERMISSIONS,
      default_events: [],
    },
    expiresAt,
  };
}

interface Conversion {
  id: number;
  slug: string;
  html_url: string;
  owner: { login: string } | null;
  pem: string;
  webhook_secret: string | null;
}

/**
 * Finishes the manifest flow: trades GitHub's code for the App and stores it
 * as a connection, key and webhook secret sealed. A state works once and only
 * within the hour; a refused code leaves no connection. People only.
 */
export async function convertGitHubApp(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  state: string,
  input: ConvertGitHubAppInput,
  now = new Date(),
): Promise<GitHubConnection> {
  requirePerson(actor);
  const { code } = parse(ConvertGitHubAppSchema, input, "Send the code GitHub gave back.");
  const pending = db
    .select()
    .from(githubAppManifests)
    .where(eq(githubAppManifests.state, state))
    .get();
  const again = "Start again with Create GitHub App in Settings.";
  if (!pending) {
    throw refused("This GitHub App setup link was already used or is unknown.", again);
  }
  if (pending.expiresAt <= now.toISOString()) {
    db.delete(githubAppManifests).where(eq(githubAppManifests.state, state)).run();
    throw refused("This GitHub App setup link expired: GitHub's codes last an hour.", again);
  }
  let app: Conversion;
  try {
    const path = `/app-manifests/${encodeURIComponent(code)}/conversions`;
    app = (await client(ctx, "").request<Conversion>("POST", path)).data;
  } catch (err) {
    if (err instanceof GitHubError && err.githubStatus >= 400 && err.githubStatus < 500) {
      throw refused(
        "GitHub refused the App's code: it expired or was already used.",
        `${again} If GitHub made the App anyway, delete it in GitHub's developer settings.`,
      );
    }
    throw err;
  }
  const at = now.toISOString();
  return transact(db, () => {
    db.delete(githubAppManifests).where(eq(githubAppManifests.state, state)).run();
    const row = db
      .insert(githubConnections)
      .values({
        kind: "app",
        account: app.owner?.login ?? pending.organization ?? "",
        repos: "[]",
        appId: app.id,
        appSlug: app.slug,
        appUrl: app.html_url,
        keyBox: ctx.box.seal(app.pem),
        webhookSecretBox: app.webhook_secret ? ctx.box.seal(app.webhook_secret) : null,
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    return toConnection(row, now);
  });
}

/** A JWT (RS256) that authenticates as the App for 9 minutes, backdated a minute for clock drift. */
export function appJwt(appId: number, pem: string, now = new Date()): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iat: seconds - 60,
    exp: seconds + 9 * 60,
    iss: String(appId),
  })}`;
  const signature = createSign("RSA-SHA256").update(body).sign(pem).toString("base64url");
  return `${body}.${signature}`;
}

/** An App connection's row; refuses a token connection. */
export function appRow(db: Database, id: number): Row & { appId: number; keyBox: string } {
  const row = getRow(db, id);
  if (row.kind !== "app" || row.appId === null || row.keyBox === null) {
    throw refused(
      `GitHub connection ${id} is a token connection, not an App.`,
      "Replace a token connection's token instead.",
    );
  }
  return row as Row & { appId: number; keyBox: string };
}

interface CachedToken {
  installationId: number;
  token: string;
  expiresAt: number;
}
const tokenCache = new WeakMap<Database, Map<number, CachedToken>>();

/** Drops the held installation token, so the next call asks GitHub for a fresh one. */
export function forgetInstallationToken(db: Database, id: number): void {
  tokenCache.get(db)?.delete(id);
}

/**
 * An installation token for an installed App connection: the cached one until
 * TOKEN_REFRESH_MS before it expires, else a fresh one from GitHub. The
 * credential every App connection hands the GitHub client.
 */
export async function installationToken(
  db: Database,
  ctx: GitHubConnectionContext,
  id: number,
  now = new Date(),
): Promise<string> {
  const row = appRow(db, id);
  if (row.installationId === null) {
    throw refused(
      `The GitHub App of connection ${id} is not installed.`,
      "Install it from Settings, then check the install.",
    );
  }
  const cache = tokenCache.get(db) ?? new Map<number, CachedToken>();
  tokenCache.set(db, cache);
  const cached = cache.get(id);
  if (
    cached?.installationId === row.installationId &&
    cached.expiresAt - TOKEN_REFRESH_MS > now.getTime()
  ) {
    return cached.token;
  }
  const jwt = appJwt(row.appId, ctx.box.open(row.keyBox), now);
  const path = `/app/installations/${row.installationId}/access_tokens`;
  const { data } = await client(ctx, jwt).request<{ token: string; expires_at: string }>(
    "POST",
    path,
  );
  cache.set(id, {
    installationId: row.installationId,
    token: data.token,
    expiresAt: Date.parse(data.expires_at),
  });
  return data.token;
}

interface Installation {
  id: number;
  account: { login: string } | null;
  html_url?: string;
  permissions?: Record<string, string>;
}

/**
 * Reads an App connection's install from GitHub and stores its id, page and
 * granted permissions. The held token goes, since a token keeps the
 * permissions it was made with.
 */
export async function refreshInstall(
  db: Database,
  ctx: GitHubConnectionContext,
  id: number,
  now = new Date(),
): Promise<Installation | undefined> {
  const row = appRow(db, id);
  const jwt = appJwt(row.appId, ctx.box.open(row.keyBox), now);
  // A private App installs only on its owner's account, so it has one install at most.
  const install = (await client(ctx, jwt).get<Installation[]>("/app/installations")).data[0];
  forgetInstallationToken(db, id);
  db.update(githubConnections)
    .set({
      installationId: install?.id ?? null,
      installationUrl: install?.html_url ?? null,
      installationPermissions: install ? JSON.stringify(install.permissions ?? {}) : null,
    })
    .where(eq(githubConnections.id, id))
    .run();
  return install;
}

/**
 * Asks GitHub where an App connection is installed and which repos the install
 * reaches, and stores both. Not installed (or uninstalled): the connection says
 * so and keeps its last repos. People only.
 */
export async function checkGitHubAppInstall(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  id: number,
  now = new Date(),
): Promise<GitHubConnection> {
  requirePerson(actor);
  const install = await refreshInstall(db, ctx, id, now);
  const set: Partial<Row> = { writeBackRefused: "[]", updatedAt: now.toISOString() };
  if (install) {
    const reader = client(ctx, await installationToken(db, ctx, id, now));
    const repos: string[] = [];
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const { data } = await reader.get<{ repositories: { full_name: string }[] }>(
        `/installation/repositories?per_page=100&page=${page}`,
      );
      repos.push(...data.repositories.map((r) => r.full_name));
      if (data.repositories.length < 100) break;
    }
    set.repos = JSON.stringify(repos);
    if (install.account) set.account = install.account.login;
  }
  const updated = db
    .update(githubConnections)
    .set(set)
    .where(eq(githubConnections.id, id))
    .returning()
    .get() as Row;
  return toConnection(updated, now);
}
