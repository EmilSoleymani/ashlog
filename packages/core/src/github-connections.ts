// GitHub connections backed by a personal access token (CONTEXT.md: GitHub
// connection, ADR 0006). Install-wide and people only. The token is a
// channel-style secret (ADR 0005): sealed or an env:ASHLOG_SECRET_* reference,
// never shown again. On save, GitHub is asked whose token it is, its expiry and
// the repos it reaches; fine-grained tokens must expire and must not write.
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { type Actor, checkActor } from "./actors.ts";
import { readEnvSecret, SECRET_MASK } from "./channels.ts";
import type { Database } from "./db/index.ts";
import {
  GITHUB_CONNECTION_KINDS,
  GITHUB_FAILURES,
  GITHUB_TOKEN_TYPES,
  githubConnections,
} from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import {
  createGitHubClient,
  GitHubError,
  githubApiUrl,
  WRITE_BACK_FEATURES,
  type WriteBackFeature,
} from "./github.ts";
import { parse } from "./issues.ts";
import { publishChange, SYNC_CHANGED } from "./live.ts";
import type { SecretBox } from "./secrets.ts";

const ENV_PREFIX = "env:";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Every token warns from this many days before it expires. */
export const EXPIRY_WARNING_DAYS = 7;
/** How many pages of 100 repos are read from GitHub at most. */
const MAX_REPO_PAGES = 10;
const HINT =
  "token is a GitHub personal access token (github_pat_... fine-grained, or ghp_... classic), " +
  "or env:ASHLOG_SECRET_<NAME> to read it from that server variable.";

export interface GitHubConnectionContext {
  box: SecretBox;
  /** Where `env:` references are looked up; defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** The GitHub API base URL; defaults to githubApiUrl(env). */
  apiUrl?: string;
  fetch?: typeof fetch;
}

export const GITHUB_CONNECTION_WARNINGS = [
  "classic_token",
  "never_expires",
  "expires_soon",
  "expired",
  "not_installed",
] as const;

const WarningSchema = z.object({
  code: z.enum(GITHUB_CONNECTION_WARNINGS),
  /** `danger` is the red "not recommended" banner; `warning` is amber. */
  severity: z.enum(["danger", "warning"]),
  message: z.string(),
});

const AppSchema = z.object({
  /** The App's id on GitHub. */
  id: z.number().int(),
  slug: z.string(),
  /** The App's page on GitHub. */
  url: z.string(),
  /** Where the person installs the App and picks its repos. */
  installUrl: z.string(),
  installed: z.boolean(),
  /** Where the App's owner changes what it asks for; null until its install is checked. */
  permissionsUrl: z.string().nullable(),
  /** The install's page, where new permissions are approved; null until its install is checked. */
  installationUrl: z.string().nullable(),
});

const WriteBackFeatureSchema = z.object({
  enabled: z.boolean(),
  /** What is missing on GitHub while it is on and can't write; null when nothing is known to be. */
  problem: z.string().nullable(),
});

const WebhooksSchema = z.object({
  /** Where GitHub sends deliveries: the App's Webhook URL. */
  url: z.string(),
  /** The newest delivery whose signature held; null until the first. */
  lastDelivery: z
    .object({
      at: z.string(),
      /** GitHub's event name, such as `pull_request`. */
      event: z.string(),
      /** The repo it was about (`owner/name`), when it was about one. */
      repo: z.string().nullable(),
    })
    .nullable(),
});
export type GitHubWebhooks = z.infer<typeof WebhooksSchema>;

/** The path GitHub posts webhook deliveries to, on every install. */
export const GITHUB_WEBHOOK_PATH = "/github/webhooks";

const FailureSchema = z.object({
  code: z.enum(GITHUB_FAILURES),
  /** What broke and how to fix it. */
  message: z.string(),
  /** When this failure episode began. */
  since: z.string(),
});

export const GitHubConnectionSchema = z.object({
  id: z.number().int(),
  kind: z.enum(GITHUB_CONNECTION_KINDS),
  /** The GitHub account the token belongs to, or the one the App is installed on (else its owner). */
  account: z.string(),
  /** A token connection's token type; null for an App. */
  tokenType: z.enum(GITHUB_TOKEN_TYPES).nullable(),
  /** SECRET_MASK for a sealed token, or the `env:` reference as saved; null for an App. */
  token: z.string().nullable(),
  /** An App connection's App; its private key and webhook secret are never returned. */
  app: AppSchema.nullable(),
  /** An App connection's webhooks; null while they are off, and for a token. */
  webhooks: WebhooksSchema.nullable(),
  /** When the token expires; null when it never does. */
  expiresAt: z.string().nullable(),
  /** The repos (`owner/name`) the token reached when it was saved. */
  repos: z.array(z.string()),
  warnings: z.array(WarningSchema),
  /** The write-back toggles (ADR 0006), all off by default. */
  writeBack: z.object({
    /** One back-link comment per link on an open linked pull request. */
    comments: WriteBackFeatureSchema,
    /** An "Ashlog: ASH-42" commit status on each head of an open linked pull request. */
    statuses: WriteBackFeatureSchema,
  }),
  /** When a watched repo was last read through it; null until the first time. */
  lastSyncedAt: z.string().nullable(),
  /** Why it fails now; null while it works. */
  failure: FailureSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GitHubConnection = z.infer<typeof GitHubConnectionSchema>;

const token = z.string().trim().min(1);
export const AddGitHubConnectionSchema = z.object({ token });
export type AddGitHubConnectionInput = z.input<typeof AddGitHubConnectionSchema>;
export const ReplaceGitHubTokenSchema = z.object({ token });
export type ReplaceGitHubTokenInput = z.input<typeof ReplaceGitHubTokenSchema>;

export type Row = typeof githubConnections.$inferSelect;

export function requirePerson(actor: Actor): void {
  if (checkActor(actor).kind !== "person") {
    throw new AshlogError(
      "person_only",
      "Only a person can see or set up GitHub connections.",
      "Ask a person to set them up in Settings or with a person token.",
    );
  }
}

const refused = (message: string, hint: string) =>
  new AshlogError("github_token_refused", message, hint);

/** What the warnings on a connection are at `now`. */
function warningsOf(row: Row, now: Date): GitHubConnection["warnings"] {
  const warnings: GitHubConnection["warnings"] = [];
  if (row.kind === "app") {
    if (row.installationId === null) {
      warnings.push({
        code: "not_installed",
        severity: "warning",
        message: "Install the App on GitHub and pick its repos, then check the install.",
      });
    }
    return warnings;
  }
  if (row.tokenType === "classic") {
    warnings.push({
      code: "classic_token",
      severity: "danger",
      message:
        "Not recommended: a classic token can write to every repo you can. " +
        "Replace it with a read-only fine-grained token or use a GitHub App connection.",
    });
  }
  if (row.expiresAt === null) {
    warnings.push({
      code: "never_expires",
      severity: "warning",
      message: "This token never expires. Give it an expiry date on GitHub.",
    });
    return warnings;
  }
  const left = Date.parse(row.expiresAt) - now.getTime();
  if (left <= 0) {
    warnings.push({
      code: "expired",
      severity: "warning",
      message: "This token has expired. Replace it to keep syncing.",
    });
  } else if (left <= EXPIRY_WARNING_DAYS * DAY_MS) {
    const days = Math.ceil(left / DAY_MS);
    warnings.push({
      code: "expires_soon",
      severity: "warning",
      message: `This token expires in ${days} day${days === 1 ? "" : "s"}. Replace it before then.`,
    });
  }
  return warnings;
}

/** The write-back toggles as saved. */
export const writeBackToggles = (row: Row): Record<WriteBackFeature, boolean> => ({
  comments: row.writeBackComments,
  statuses: row.writeBackStatuses,
});

/** The GitHub permissions that allow each feature, any one of them, as an install reports them. */
const WRITE_PERMISSIONS: Record<WriteBackFeature, string[]> = {
  comments: ["pull_requests", "issues"],
  statuses: ["statuses"],
};
const FEATURE_TEXT: Record<WriteBackFeature, { cannot: string; permission: string }> = {
  comments: { cannot: "comment on pull requests", permission: "Pull requests" },
  statuses: { cannot: "set commit statuses", permission: "Commit statuses" },
};

/** Whether an App's install may write for a feature, as far as its last check tells. */
export function installMayWrite(row: Row, feature: WriteBackFeature): boolean {
  const granted = JSON.parse(row.installationPermissions ?? "{}") as Record<string, string>;
  return WRITE_PERMISSIONS[feature].some((p) => granted[p] === "write");
}

/** Whether GitHub last refused a feature because the credential lacks its permission. */
export const wasRefused = (row: Row, feature: WriteBackFeature): boolean =>
  (JSON.parse(row.writeBackRefused) as string[]).includes(feature);

function writeBackProblem(row: Row, feature: WriteBackFeature): string | null {
  if (!writeBackToggles(row)[feature]) return null;
  const { cannot, permission } = FEATURE_TEXT[feature];
  if (row.kind === "app") {
    // Not installed has its own warning.
    if (row.installationId === null) return null;
    if (installMayWrite(row, feature) && !wasRefused(row, feature)) return null;
    return (
      `The App may not ${cannot} yet. Set its ${permission} permission to Read and write ` +
      "on GitHub, approve the change for the install, then check the install."
    );
  }
  if (!wasRefused(row, feature)) return null;
  return row.tokenType === "classic"
    ? `GitHub refused to let this token ${cannot}. Replace it with one that has the repo scope.`
    : `GitHub refused to let this token ${cannot}. Replace it with one whose ${permission} ` +
        "permission is Read and write.";
}

const writeBackOf = (row: Row) =>
  Object.fromEntries(
    WRITE_BACK_FEATURES.map((f) => [
      f,
      { enabled: writeBackToggles(row)[f], problem: writeBackProblem(row, f) },
    ]),
  ) as GitHubConnection["writeBack"];

/** The App's permissions page, beside its install's: /settings/... or /organizations/x/settings/... */
const permissionsUrl = (installationUrl: string | null, slug: string) =>
  installationUrl?.replace(/\/installations\/\d+$/, `/apps/${slug}/permissions`) ?? null;

/** A connection's webhooks as they are stored; null while they are off. */
export function webhooksOf(
  row: Pick<Row, "webhookUrl" | "webhookLastDelivery">,
): GitHubWebhooks | null {
  if (row.webhookUrl === null) return null;
  return {
    url: `${row.webhookUrl}${GITHUB_WEBHOOK_PATH}`,
    lastDelivery: row.webhookLastDelivery ? JSON.parse(row.webhookLastDelivery) : null,
  };
}

export function toConnection(row: Row, now: Date): GitHubConnection {
  const app =
    row.kind === "app" && row.appId !== null && row.appSlug && row.appUrl
      ? {
          id: row.appId,
          slug: row.appSlug,
          url: row.appUrl,
          installUrl: `${row.appUrl}/installations/new`,
          installed: row.installationId !== null,
          permissionsUrl: permissionsUrl(row.installationUrl, row.appSlug),
          installationUrl: row.installationUrl,
        }
      : null;
  return {
    id: row.id,
    kind: row.kind,
    account: row.account,
    tokenType: row.tokenType,
    token: row.kind === "app" ? null : row.tokenEnv ? `${ENV_PREFIX}${row.tokenEnv}` : SECRET_MASK,
    app,
    webhooks: webhooksOf(row),
    expiresAt: row.expiresAt,
    repos: JSON.parse(row.repos),
    warnings: warningsOf(row, now),
    writeBack: writeBackOf(row),
    lastSyncedAt: row.lastSyncedAt,
    failure:
      row.failure && row.failingSince
        ? { code: row.failure, message: row.failureMessage ?? "", since: row.failingSince }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** GitHub's expiry header ("2027-01-15 12:00:00 UTC") as an ISO time; null when absent. */
function parseExpiry(header: string | null): string | null {
  if (!header) return null;
  const at = Date.parse(header.replace(" UTC", "Z").replace(" ", "T"));
  const parsed = Number.isNaN(at) ? Date.parse(header) : at;
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

interface RepoInfo {
  full_name: string;
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean };
}

/**
 * Asks GitHub about a token and applies the token rules; returns what is stored
 * about it. A fine-grained token may write only for a connection with write-back on.
 */
async function inspectToken(ctx: GitHubConnectionContext, value: string, mayWrite: boolean) {
  const tokenType = value.startsWith("github_pat_")
    ? "fine_grained"
    : value.startsWith("ghp_")
      ? "classic"
      : undefined;
  if (!tokenType) {
    throw refused("That is not a GitHub personal access token.", HINT);
  }
  const client = createGitHubClient({
    credential: value,
    baseUrl: ctx.apiUrl ?? githubApiUrl(ctx.env ?? process.env),
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
  });
  let user: Awaited<ReturnType<typeof client.get<{ login: string }>>>;
  try {
    user = await client.get<{ login: string }>("/user");
  } catch (err) {
    if (err instanceof GitHubError && err.githubStatus === 401) {
      throw refused(
        "GitHub refused this token: it is wrong, revoked or expired.",
        "Copy the token again from GitHub's developer settings, or make a new one.",
      );
    }
    throw err;
  }
  const expiresAt = parseExpiry(user.headers.get("github-authentication-token-expiration"));
  if (tokenType === "fine_grained" && expiresAt === null) {
    throw refused(
      "Fine-grained tokens must have an expiry date, and this one never expires.",
      "Make a new fine-grained token with an expiry date (GitHub suggests 30-90 days).",
    );
  }
  const repos: RepoInfo[] = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const { data } = await client.get<RepoInfo[]>(`/user/repos?per_page=100&page=${page}`);
    repos.push(...data);
    if (data.length < 100) break;
  }
  if (tokenType === "fine_grained" && !mayWrite) {
    const writes = repos.filter(
      (r) => r.permissions?.push || r.permissions?.maintain || r.permissions?.admin,
    );
    if (writes.length > 0) {
      throw refused(
        `This token can write to ${writes.map((r) => r.full_name).join(", ")}, ` +
          "and this connection only reads from GitHub.",
        "Make a fine-grained token with read-only permissions (Metadata, Pull requests, " +
          "Commit statuses and Issues: Read-only). A token that writes is only for a " +
          "connection with write-back on.",
      );
    }
  }
  return {
    account: user.data.login,
    tokenType,
    expiresAt,
    repos: JSON.stringify(repos.map((r) => r.full_name)),
  } as const;
}

/** Checks a token with GitHub and turns it into what is stored: sealed, or an env reference. */
async function storeToken(ctx: GitHubConnectionContext, raw: string, mayWrite = false) {
  const ref = readEnvSecret(raw, ctx.env);
  const info = await inspectToken(ctx, ref?.value ?? raw, mayWrite);
  return {
    ...info,
    tokenBox: ref ? null : ctx.box.seal(raw),
    tokenEnv: ref ? ref.envName : null,
  };
}

export function getRow(db: Database, id: number): Row {
  const row = db.select().from(githubConnections).where(eq(githubConnections.id, id)).get();
  if (!row) {
    throw notFound(
      `There is no GitHub connection ${id}.`,
      "List them with GET /github/connections.",
    );
  }
  return row;
}

/** Every GitHub connection, oldest first, tokens masked. People only. */
export function listGitHubConnections(
  db: Database,
  actor: Actor,
  now = new Date(),
): GitHubConnection[] {
  requirePerson(actor);
  return db
    .select()
    .from(githubConnections)
    .orderBy(asc(githubConnections.id))
    .all()
    .map((row) => toConnection(row, now));
}

/** Adds a token connection after checking the token with GitHub. People only. */
export async function addGitHubConnection(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  input: AddGitHubConnectionInput,
  now = new Date(),
): Promise<GitHubConnection> {
  requirePerson(actor);
  const fields = parse(AddGitHubConnectionSchema, input, HINT);
  const stored = await storeToken(ctx, fields.token);
  const at = now.toISOString();
  const row = db
    .insert(githubConnections)
    .values({ kind: "token", ...stored, createdAt: at, updatedAt: at })
    .returning()
    .get();
  return toConnection(row, now);
}

/** Replaces a connection's token; what GitHub says about the new one replaces the old. People only. */
export async function replaceGitHubConnectionToken(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  id: number,
  input: ReplaceGitHubTokenInput,
  now = new Date(),
): Promise<GitHubConnection> {
  requirePerson(actor);
  const fields = parse(ReplaceGitHubTokenSchema, input, HINT);
  const before = getRow(db, id);
  if (before.kind === "app") {
    throw refused(
      "This is a GitHub App connection: it has no token to replace.",
      "Change an App's repos on GitHub, then check the install again.",
    );
  }
  const mayWrite = Object.values(writeBackToggles(before)).includes(true);
  const stored = await storeToken(ctx, fields.token, mayWrite);
  const row = db
    .update(githubConnections)
    .set({ ...stored, writeBackRefused: "[]", updatedAt: now.toISOString() })
    .where(eq(githubConnections.id, id))
    .returning()
    .get() as Row;
  return toConnection(row, now);
}

/**
 * Removes a connection and its token for good. Links to pull requests are kept
 * (ADR 0006): they are never deleted with a connection. People only.
 */
export function removeGitHubConnection(db: Database, actor: Actor, id: number): void {
  requirePerson(actor);
  getRow(db, id);
  db.delete(githubConnections).where(eq(githubConnections.id, id)).run();
  publishChange(db, SYNC_CHANGED);
}
