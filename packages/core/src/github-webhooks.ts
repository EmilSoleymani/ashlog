// Webhooks for GitHub App connections (ADR 0006). A person supplies the public
// URL GitHub can reach Ashlog at and pastes that URL and the secret Ashlog made
// into the App's settings. Every delivery must carry an HMAC-SHA256 signature
// made with that secret, and a body taken before is dropped. A delivery is only
// a hint: what it says is never stored, the poller reads the pull request or
// commit it names from GitHub, so late or out-of-order deliveries do no harm.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "./actors.ts";
import { type Database, transact } from "./db/index.ts";
import { githubConnections, githubWebhookDeliveries } from "./db/schema.ts";
import { AshlogError, validationFailed } from "./errors.ts";
import { appRow } from "./github-apps.ts";
import {
  type GitHubConnection,
  type GitHubConnectionContext,
  GitHubConnectionSchema,
  type Row,
  requirePerson,
  toConnection,
  webhooksOf,
} from "./github-connections.ts";
import { parse } from "./issues.ts";

/** The events Ashlog reacts to; the App subscribes to these. */
export const GITHUB_WEBHOOK_EVENTS = [
  "pull_request",
  "pull_request_review",
  "check_suite",
  "check_run",
  "status",
] as const;
/** GitHub's own cap on a payload. */
export const MAX_WEBHOOK_BYTES = 25 * 1024 * 1024;
/** How long a taken body is remembered. An older one sent again only causes one extra read. */
export const REPLAY_KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const isPublicOrigin = (value: string) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.href === `${url.origin}/`;
};

export const EnableGitHubWebhooksSchema = z.object({
  /** The address GitHub reaches this Ashlog at. */
  publicUrl: z
    .string()
    .trim()
    .refine(isPublicOrigin, "must be https://host[:port] with nothing after it"),
  /** Make a new secret although webhooks are on already. */
  newSecret: z.boolean().optional(),
});
export type EnableGitHubWebhooksInput = z.input<typeof EnableGitHubWebhooksSchema>;

export const EnabledGitHubWebhooksSchema = z.object({
  connection: GitHubConnectionSchema,
  /** The new webhook secret, returned this once; null when the secret did not change. */
  secret: z.string().nullable(),
});
export type EnabledGitHubWebhooks = z.infer<typeof EnabledGitHubWebhooksSchema>;

/** What a delivery says changed: one pull request, or the CI of one commit. */
export type GitHubChange = { repo: string; number: number } | { repo: string; sha: string };

export interface GitHubDelivery {
  /** The X-Hub-Signature-256 header. */
  signature: string | undefined;
  /** The X-GitHub-Event header. */
  event: string | undefined;
  /** Reads the raw body, which the signature covers; not called when the delivery can't be valid. */
  body: () => Promise<Uint8Array>;
}

/** True once deliveries Ashlog reacts to arrive, so polling may slow down to a reconcile. */
export function webhooksArrive(row: Row): boolean {
  const event = webhooksOf(row)?.lastDelivery?.event;
  return (GITHUB_WEBHOOK_EVENTS as readonly (string | undefined)[]).includes(event);
}

function store(db: Database, id: number, set: Partial<Row>, now: Date): GitHubConnection {
  const row = db
    .update(githubConnections)
    .set({ ...set, updatedAt: now.toISOString() })
    .where(eq(githubConnections.id, id))
    .returning()
    .get() as Row;
  return toConnection(row, now);
}

/**
 * Turns on an App connection's webhooks at a public URL, with a new secret
 * that is returned once; on already, it changes the URL and keeps the secret
 * unless `newSecret`. Polling keeps its pace until deliveries arrive. People only.
 */
export function enableGitHubWebhooks(
  db: Database,
  ctx: GitHubConnectionContext,
  actor: Actor,
  id: number,
  input: EnableGitHubWebhooksInput,
  now = new Date(),
): EnabledGitHubWebhooks {
  requirePerson(actor);
  const fields = parse(
    EnableGitHubWebhooksSchema,
    input,
    "publicUrl is the https address GitHub reaches Ashlog at, such as https://ashlog.example.com.",
  );
  const webhookUrl = new URL(fields.publicUrl).origin;
  return transact(db, () => {
    const row = appRow(db, id);
    if (row.webhookUrl !== null && !fields.newSecret) {
      return { connection: store(db, id, { webhookUrl }, now), secret: null };
    }
    const secret = randomBytes(32).toString("hex");
    const set = { webhookUrl, webhookSecretBox: ctx.box.seal(secret), webhookLastDelivery: null };
    return { connection: store(db, id, set, now), secret };
  });
}

/** Turns an App connection's webhooks off and drops their secret. People only. */
export function disableGitHubWebhooks(
  db: Database,
  actor: Actor,
  id: number,
  now = new Date(),
): GitHubConnection {
  requirePerson(actor);
  return transact(db, () => {
    appRow(db, id);
    const off = { webhookUrl: null, webhookSecretBox: null, webhookLastDelivery: null };
    return store(db, id, off, now);
  });
}

type Listener = (change: GitHubChange) => void;
const listeners = new WeakMap<Database, Set<Listener>>();

/** Calls `listener` with what each accepted delivery is about. Returns the unsubscribe. */
export function onGitHubChange(db: Database, listener: Listener): () => void {
  const held = listeners.get(db) ?? new Set();
  listeners.set(db, held);
  held.add(listener);
  return () => held.delete(listener);
}

const Repository = z.object({ repository: z.object({ full_name: z.string() }) });
const Pull = z.object({ pull_request: z.object({ number: z.number().int().positive() }) });
const Suite = z.object({ check_suite: z.object({ head_sha: z.string() }) });
const CheckRun = z.object({ check_run: z.object({ head_sha: z.string() }) });
const Status = z.object({ sha: z.string() });

/** What a payload says changed; undefined for an event Ashlog does not react to. */
function changeOf(event: string, repo: string | null, payload: unknown): GitHubChange | undefined {
  if (repo === null) return undefined;
  switch (event) {
    case "pull_request":
    case "pull_request_review": {
      const number = Pull.safeParse(payload).data?.pull_request.number;
      return number === undefined ? undefined : { repo, number };
    }
    case "check_suite":
    case "check_run":
    case "status": {
      const sha =
        event === "check_suite"
          ? Suite.safeParse(payload).data?.check_suite.head_sha
          : event === "check_run"
            ? CheckRun.safeParse(payload).data?.check_run.head_sha
            : Status.safeParse(payload).data?.sha;
      return sha === undefined ? undefined : { repo, sha };
    }
  }
  return undefined;
}

/** One answer for every delivery that fails, so it tells a stranger nothing. */
const refused = () =>
  new AshlogError(
    "webhook_refused",
    "This webhook delivery is not signed with a secret Ashlog knows.",
    "Paste the webhook URL and secret from Ashlog's Settings into the GitHub App.",
  );

/**
 * Takes a delivery. Its signature says which App connection it is for: no
 * match, and it is refused. A body that connection took before is dropped as
 * `replayed`. Otherwise it is noted as the last delivery and announced to
 * onGitHubChange, without waiting for the read that follows.
 */
export async function receiveGitHubWebhook(
  db: Database,
  ctx: GitHubConnectionContext,
  delivery: GitHubDelivery,
  now = new Date(),
): Promise<"accepted" | "replayed"> {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(delivery.signature ?? "")?.[1];
  const on = isNotNull(githubConnections.webhookUrl);
  if (!hex || !db.select({ id: githubConnections.id }).from(githubConnections).where(on).get()) {
    throw refused();
  }
  const body = await delivery.body();
  const signature = Buffer.from(hex, "hex");
  // Read after the body, so a secret replaced meanwhile no longer counts.
  const connection = db
    .select()
    .from(githubConnections)
    .where(on)
    .all()
    .find(({ webhookSecretBox }) => {
      if (webhookSecretBox === null) return false;
      const key = ctx.box.open(webhookSecretBox);
      return timingSafeEqual(createHmac("sha256", key).update(body).digest(), signature);
    });
  if (!connection) throw refused();

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    throw validationFailed(
      "This webhook delivery is not JSON.",
      "Set the webhook's content type to application/json on GitHub.",
    );
  }
  const event = delivery.event ?? "unknown";
  const repo = Repository.safeParse(payload).data?.repository.full_name ?? null;
  const at = now.toISOString();
  const taken = transact(db, () => {
    const { changes } = db
      .insert(githubWebhookDeliveries)
      .values({
        connectionId: connection.id,
        bodyHash: createHash("sha256").update(body).digest("hex"),
        receivedAt: at,
      })
      .onConflictDoNothing()
      .run();
    if (Number(changes) === 0) return false;
    db.delete(githubWebhookDeliveries)
      .where(
        and(
          eq(githubWebhookDeliveries.connectionId, connection.id),
          lt(
            githubWebhookDeliveries.receivedAt,
            new Date(now.getTime() - REPLAY_KEEP_DAYS * DAY_MS).toISOString(),
          ),
        ),
      )
      .run();
    // Not updatedAt: the poller keeps its GitHub client, and its ETags, while that stays.
    db.update(githubConnections)
      .set({ webhookLastDelivery: JSON.stringify({ at, event, repo }) })
      .where(eq(githubConnections.id, connection.id))
      .run();
    return true;
  });
  if (!taken) return "replayed";
  const change = changeOf(event, repo, payload);
  if (change) for (const listener of listeners.get(db) ?? []) listener(change);
  return "accepted";
}
