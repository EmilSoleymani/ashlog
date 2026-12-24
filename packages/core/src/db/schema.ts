import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Key-value facts about this Ashlog instance. The first migration creates it so
// every database has a schema version from its first start.
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// The class of model an issue recommends (CONTEXT.md: Model tier, ADR 0008),
// highest first. Fixed and the same on every board.
export const MODEL_TIERS = ["frontier", "standard", "light"] as const;

// A board owns its issues (ADR 0001). Its key prefixes every issue key, so it
// never changes after creation in v1.
export const boards = sqliteTable(
  "boards",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    ownerId: text("owner_id").notNull(),
    // The number the board's next issue gets. Only ever goes up, so numbers are
    // never reused, even after an issue is archived or moved away.
    nextIssueNumber: integer("next_issue_number").notNull().default(1),
    // The model tier of issues whose whole parent chain sets none.
    defaultModelTier: text("default_model_tier", { enum: MODEL_TIERS })
      .notNull()
      .default("standard"),
    // Lets notification channels send to private, loopback and link-local
    // addresses, for a receiver on a home network (ADR 0005).
    allowPrivateDestinations: integer("allow_private_destinations", { mode: "boolean" })
      .notNull()
      .default(false),
    // How long a run holding one of the board's issues may go without a
    // heartbeat before it is stale, and before it is dead and loses its claim
    // (CONTEXT.md: Heartbeat, ADR 0003). Dead is always the longer one.
    staleAfterMinutes: integer("stale_after_minutes").notNull().default(60),
    deadAfterMinutes: integer("dead_after_minutes").notNull().default(720),
    // Moves an issue from In review to Done once its linked pull requests are
    // closed and at least one was merged (CONTEXT.md: Done on merge, ADR 0007).
    doneOnMerge: integer("done_on_merge", { mode: "boolean" }).notNull().default(true),
    // Set while the board is archived (CONTEXT.md: Archived). Its issues are then
    // hidden from lists but still found by key.
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("boards_key_unique").on(sql`lower(${t.key})`)],
);

// The fixed meanings behind columns (CONTEXT.md: Status category), in default order.
export const STATUS_CATEGORIES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const;

// One stage on a board, mapped to exactly one status category. `position` is the
// column's 0-based place in the board's left-to-right flow, kept dense by the core.
export const columns = sqliteTable(
  "columns",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    name: text("name").notNull(),
    category: text("category", { enum: STATUS_CATEGORIES }).notNull(),
    position: integer("position").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("columns_board_position").on(t.boardId, t.position)],
);

// The kinds of issue (CONTEXT.md: Ticket type). A field, never a label.
export const TICKET_TYPES = ["epic", "story", "task", "bug", "spike"] as const;

// The kinds of actor (CONTEXT.md: Actor). An agent actor's id is its agent name.
// "github" is GitHub itself, for changes the pull request poller makes (ADR 0007).
export const ACTOR_KINDS = ["person", "agent", "github"] as const;

// Whether and by whom an open issue can be picked up (CONTEXT.md: Readiness).
export const READINESS = [
  "needs_triage",
  "needs_info",
  "ready_for_agent",
  "ready_for_human",
] as const;

// An issue belongs to one board and sits in one of its columns (its status). Its
// key is the board key plus `number`. `rank` orders a column's issues, highest
// first (see rank.ts). `version` goes up by one on every change, for
// `if_version` checks (ADR 0010). `parent_id` is the issue it sits under, on
// the same board; the core keeps the hierarchy at three levels (ADR 0002).
// `model_tier` is only the issue's own tier; the effective one is computed.
// Issues and boards are never deleted (a database trigger refuses it); archiving
// is the only way to remove one.
export const issues = sqliteTable(
  "issues",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    columnId: integer("column_id")
      .notNull()
      .references(() => columns.id),
    number: integer("number").notNull(),
    type: text("type", { enum: TICKET_TYPES }).notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    readiness: text("readiness", { enum: READINESS }).notNull(),
    rank: text("rank").notNull(),
    parentId: integer("parent_id").references((): AnySQLiteColumn => issues.id),
    // The issue's own model tier; null takes its parent's, then the board's default.
    modelTier: text("model_tier", { enum: MODEL_TIERS }),
    // The claim (CONTEXT.md: Claim): who holds the issue and since when, all null
    // when nobody does. An agent's claim also records its run.
    claimActorKind: text("claim_actor_kind", { enum: ACTOR_KINDS }),
    claimActorId: text("claim_actor_id"),
    claimRunId: integer("claim_run_id").references((): AnySQLiteColumn => runs.id),
    claimedAt: text("claimed_at"),
    // Send-backs in a row (CONTEXT.md: Send-back); the second drops readiness to
    // Needs triage and starts the count again.
    sendBacks: integer("send_backs").notNull().default(0),
    // When a run last handed the issue back done (CONTEXT.md: Hand back). Claim
    // next marks the comments made after it as new; null until the first one.
    doneHandedBackAt: text("done_handed_back_at"),
    // The agent run that created the issue, null for a person's. An agent may
    // edit the sub-issues its own run created under its held issue.
    createdRunId: integer("created_run_id").references((): AnySQLiteColumn => runs.id),
    version: integer("version").notNull().default(1),
    // Set while the issue is archived: hidden from lists, still found by key and linked.
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("issues_board_number_unique").on(t.boardId, t.number),
    index("issues_column_rank").on(t.columnId, t.rank),
    index("issues_parent").on(t.parentId),
  ],
);

// A free-form tag defined per board (CONTEXT.md: Label). Names are unique per
// board, ignoring case. An archived label (archived_at set) stays on the issues
// that have it but cannot be newly attached.
export const labels = sqliteTable(
  "labels",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    name: text("name").notNull(),
    color: text("color").notNull(),
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("labels_board_name_unique").on(t.boardId, sql`lower(${t.name})`)],
);

// Which labels each issue has.
export const issueLabels = sqliteTable(
  "issue_labels",
  {
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    labelId: integer("label_id")
      .notNull()
      .references(() => labels.id),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.labelId] }),
    index("issue_labels_label").on(t.labelId),
  ],
);

// Old issue keys of moved issues (CONTEXT.md: Issue key): `number` on
// `board_id` was once this issue's key. Board numbers are never reused, so an
// alias never collides with a live key.
export const issueKeyAliases = sqliteTable(
  "issue_key_aliases",
  {
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    number: integer("number").notNull(),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.number] }),
    index("issue_key_aliases_issue").on(t.issueId),
  ],
);

// The states a pull request can be in on GitHub, merged told apart from closed.
export const PULL_REQUEST_STATES = ["draft", "open", "merged", "closed"] as const;

// The states of a CI rollup; none means the commit has no CI.
export const CI_ROLLUP_STATES = ["passing", "failing", "pending", "none"] as const;
/** Where the reviews of a pull request stand; null (no row value) while nobody approved or asked for changes. */
export const REVIEW_DECISIONS = ["approved", "changes_requested"] as const;

// Ashlog's record of a GitHub pull request (CONTEXT.md: Linked pull request,
// ADR 0007), kept up to date by the poller. `repo` is owner/name. A pull request
// first known from a done hand-back has a null `state` until the poller sees it.
// `run_id` is the run its `Ashlog-Run` trailer names, and so its agent.
// The `ci_*` columns hold the CI rollup of the commit `ci_sha`; `ci_failing` is a
// JSON list of names.
// `changes_requested` is a JSON list of its changes-requested reviews, oldest
// first, and `changes_requested_at` when the latest was submitted (ISO with
// milliseconds, like every time Ashlog writes, so the two compare as text).
export const pullRequests = sqliteTable(
  "pull_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    repo: text("repo").notNull(),
    number: integer("number").notNull(),
    url: text("url").notNull(),
    state: text("state", { enum: PULL_REQUEST_STATES }),
    title: text("title"),
    branch: text("branch"),
    headSha: text("head_sha"),
    author: text("author"),
    runId: integer("run_id").references((): AnySQLiteColumn => runs.id),
    openedAt: text("opened_at"),
    closedAt: text("closed_at"),
    mergedAt: text("merged_at"),
    githubUpdatedAt: text("github_updated_at"),
    syncedAt: text("synced_at"),
    createdAt: text("created_at").notNull(),
    ciSha: text("ci_sha"),
    ciState: text("ci_state", { enum: CI_ROLLUP_STATES }),
    ciFailing: text("ci_failing"),
    ciStatusesOnly: integer("ci_statuses_only", { mode: "boolean" }),
    changesRequested: text("changes_requested"),
    changesRequestedAt: text("changes_requested_at"),
    reviewDecision: text("review_decision", { enum: REVIEW_DECISIONS }),
  },
  (t) => [uniqueIndex("pull_requests_repo_number").on(sql`lower(${t.repo})`, t.number)],
);

// How a pull request came to be linked to an issue (ADR 0007).
export const PULL_REQUEST_LINK_SOURCES = ["key", "hand_back", "hand"] as const;

// Links between issues and pull requests; many-to-many. `run_id` is the run
// whose done hand-back brought it, or that linked it by hand. `removed_at` marks a
// link someone removed: it no longer counts, and nothing automatic brings it back.
export const pullRequestLinks = sqliteTable(
  "pull_request_links",
  {
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id),
    source: text("source", { enum: PULL_REQUEST_LINK_SOURCES }).notNull(),
    runId: integer("run_id").references((): AnySQLiteColumn => runs.id),
    createdAt: text("created_at").notNull(),
    removedAt: text("removed_at"),
    commentedAt: text("commented_at"),
    statusSha: text("status_sha"),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.pullRequestId] }),
    index("pull_request_links_pull_request").on(t.pullRequestId),
  ],
);

// Blocked-by links (CONTEXT.md: Blocked by): `issue_id` is blocked by
// `blocker_id`. Either may be on any board. Blocked is computed from these and
// the blockers' status categories, never stored.
export const issueLinks = sqliteTable(
  "issue_links",
  {
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    blockerId: integer("blocker_id")
      .notNull()
      .references(() => issues.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.blockerId] }),
    index("issue_links_blocker").on(t.blockerId),
  ],
);

// What a change did, named `<subject>.<verb>`.
export const ACTIVITY_ACTIONS = [
  "board.created",
  "board.updated",
  "board.archived",
  "board.restored",
  "column.added",
  "column.updated",
  "column.removed",
  "issue.created",
  "issue.updated",
  "issue.moved",
  "issue.moved_out",
  "issue.moved_in",
  "issue.archived",
  "issue.restored",
  "issue.claimed",
  "issue.released",
  "issue.sent_back",
  "issue.handed_back",
  "issue.parent_changed",
  "issue.child_added",
  "issue.child_removed",
  "issue.labeled",
  "issue.unlabeled",
  "issue.blocker_added",
  "issue.blocker_removed",
  "issue.blocking_added",
  "issue.blocking_removed",
  "label.created",
  "label.updated",
  "comment.added",
  "comment.edited",
  "epic_note.added",
  "epic_note.edited",
  "channel.added",
  "channel.updated",
  "channel.removed",
  "question.asked",
  "question.answered",
  "question.withdrawn",
  "pull_request.linked",
  "pull_request.unlinked",
  "pull_request.updated",
  "pull_request.merged",
] as const;

// One change to a board or issue (CONTEXT.md: Activity). Append-only: the core
// only ever inserts rows. `changes` is JSON: field name -> { from, to }.
// `column_id` has no foreign key because removed columns keep their activity;
// `label_id` names the label of a label.* or issue.(un)labeled change, and
// `comment_id` the comment of a comment.* change, and `note_id` the epic note
// of an epic_note.* change. `channel_id` names the notification channel of a
// channel.* change; no foreign key, because removed channels keep their activity.
// `question_id` names the question of a question.* change, and
// `pull_request_id` the pull request of a pull_request.* change.
export const activity = sqliteTable(
  "activity",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    issueId: integer("issue_id").references(() => issues.id),
    columnId: integer("column_id"),
    labelId: integer("label_id"),
    commentId: integer("comment_id"),
    noteId: integer("note_id"),
    channelId: integer("channel_id"),
    questionId: integer("question_id"),
    pullRequestId: integer("pull_request_id"),
    action: text("action", { enum: ACTIVITY_ACTIONS }).notNull(),
    changes: text("changes").notNull(),
    actorKind: text("actor_kind", { enum: ACTOR_KINDS }).notNull(),
    actorId: text("actor_id").notNull(),
    runId: integer("run_id").references(() => runs.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("activity_board_id").on(t.boardId, t.id),
    index("activity_issue_id").on(t.issueId, t.id),
  ],
);

// A Markdown message on an issue by an actor (CONTEXT.md: Comment). Only its
// author edits it; `edited_at` is set by the last edit. An agent's comment
// records its run, so it can show the run's session link.
export const comments = sqliteTable(
  "comments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    body: text("body").notNull(),
    actorKind: text("actor_kind", { enum: ACTOR_KINDS }).notNull(),
    actorId: text("actor_id").notNull(),
    runId: integer("run_id").references(() => runs.id),
    createdAt: text("created_at").notNull(),
    editedAt: text("edited_at"),
  },
  (t) => [index("comments_issue_id").on(t.issueId, t.id)],
);

// The four kinds of epic note (CONTEXT.md: Epic notes).
export const EPIC_NOTE_KINDS = ["decision", "risk", "learning", "update"] as const;

// A typed entry on an epic. `fields` is JSON holding the kind's own fields
// (title, what, why, state and so on); the core validates them per kind.
export const epicNotes = sqliteTable(
  "epic_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    kind: text("kind", { enum: EPIC_NOTE_KINDS }).notNull(),
    fields: text("fields").notNull(),
    actorKind: text("actor_kind", { enum: ACTOR_KINDS }).notNull(),
    actorId: text("actor_id").notNull(),
    // An agent's note records its run, so it can show the run's harness and session link.
    runId: integer("run_id").references(() => runs.id),
    createdAt: text("created_at").notNull(),
    editedAt: text("edited_at"),
  },
  (t) => [index("epic_notes_issue_kind").on(t.issueId, t.kind, t.id)],
);

// The issues an epic note lists as related. They may be on any board.
export const epicNoteIssues = sqliteTable(
  "epic_note_issues",
  {
    noteId: integer("note_id")
      .notNull()
      .references(() => epicNotes.id),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.issueId] })],
);

// A named, non-human actor (CONTEXT.md: Agent). Made together with its first
// agent token; the name is how it appears in activity and never changes.
export const agents = sqliteTable(
  "agents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    ownerId: text("owner_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("agents_name_unique").on(sql`lower(${t.name})`)],
);

// The kinds of API token (CONTEXT.md: Person token, Agent token).
export const TOKEN_KINDS = ["person", "agent"] as const;

// An API token (ADR 0009). Only the SHA-256 hash of the secret is stored; the
// plaintext exists only in the create response. `expires_at` null means it never
// expires. `person_id` is the person who made it, and the one a person token acts as.
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    kind: text("kind", { enum: TOKEN_KINDS }).notNull(),
    personId: text("person_id").notNull(),
    agentId: integer("agent_id").references(() => agents.id),
    readOnly: integer("read_only", { mode: "boolean" }).notNull().default(false),
    secretHash: text("secret_hash").notNull(),
    expiresAt: text("expires_at"),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("api_tokens_secret_hash").on(t.secretHash)],
);

// A browser session (CONTEXT.md: Browser session, ADR 0019): what the web UI's
// HttpOnly cookie stands for. Only the SHA-256 hash of the cookie's secret is
// stored. It acts through the person token it was made from, so revoking or
// expiring that token ends it; signing out deletes the row.
export const browserSessions = sqliteTable(
  "browser_sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tokenId: integer("token_id")
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    secretHash: text("secret_hash").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("browser_sessions_secret_hash").on(t.secretHash),
    index("browser_sessions_token").on(t.tokenId),
  ],
);

export const RUN_END_REASONS = ["end_run", "dead"] as const;

// One execution of an agent (CONTEXT.md: Run, ADR 0003). The server makes the id;
// any call carrying it moves `last_heartbeat_at`. `ended_at` is set by end_run,
// or by the sweep when the run is dead.
export const runs = sqliteTable(
  "runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    agentId: integer("agent_id")
      .notNull()
      .references(() => agents.id),
    harness: text("harness").notNull(),
    host: text("host").notNull(),
    sessionLink: text("session_link").notNull(),
    model: text("model"),
    startedAt: text("started_at").notNull(),
    lastHeartbeatAt: text("last_heartbeat_at").notNull(),
    endedAt: text("ended_at"),
    // When the sweep marked it stale; a heartbeat clears it.
    staleAt: text("stale_at"),
    // Why it ended: end_run, or the sweep found it dead.
    endReason: text("end_reason", { enum: RUN_END_REASONS }),
  },
  (t) => [index("runs_agent_id").on(t.agentId, t.id)],
);

export const CHANNEL_KINDS = ["webhook", "discord", "telegram"] as const;
export const CHANNEL_EVENTS = [
  "question_asked",
  "run_stale",
  "run_dead",
  "github_connection_failing",
  "ci_failure_reported",
] as const;

// One destination on a board and the events it receives (CONTEXT.md:
// Notification channel, ADR 0005). Its channel secret (webhook URL or bot
// token) is either `secret_box`, AES-256-GCM sealed with a key kept outside the
// database, or `secret_env`, the name of an ASHLOG_SECRET_* variable; exactly
// one is set. `events` is a JSON array of CHANNEL_EVENTS.
export const notificationChannels = sqliteTable(
  "notification_channels",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    kind: text("kind", { enum: CHANNEL_KINDS }).notNull(),
    name: text("name").notNull(),
    events: text("events").notNull(),
    secretBox: text("secret_box"),
    secretEnv: text("secret_env"),
    // The Telegram chat a bot posts to; null for the other kinds.
    chatId: text("chat_id"),
    // Generic webhooks only: the sealed key their HMAC-SHA256 signature uses.
    signingSecretBox: text("signing_secret_box"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("notification_channels_board_id").on(t.boardId, t.id)],
);

// What a delivery attempt was for: one of the channel's events, or a test message.
export const NOTIFICATION_PURPOSES = [...CHANNEL_EVENTS, "test"] as const;

// One try at sending a message to a notification channel (ADR 0005: every
// attempt is logged). `issue_id` is null for a test message.
export const notificationAttempts = sqliteTable(
  "notification_attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    channelId: integer("channel_id")
      .notNull()
      .references(() => notificationChannels.id, { onDelete: "cascade" }),
    purpose: text("purpose", { enum: NOTIFICATION_PURPOSES }).notNull(),
    issueId: integer("issue_id").references(() => issues.id),
    attempt: integer("attempt").notNull(),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    status: integer("status"),
    error: text("error"),
    at: text("at").notNull(),
  },
  (t) => [index("notification_attempts_channel_id").on(t.channelId, t.id)],
);

export const GITHUB_CONNECTION_KINDS = ["token", "app"] as const;
export const GITHUB_TOKEN_TYPES = ["fine_grained", "classic"] as const;
/** Why syncing through a GitHub connection fails: its credential, or one repo it lost. */
export const GITHUB_FAILURES = [
  "token_expired",
  "token_refused",
  "app_uninstalled",
  "credential_unavailable",
  "repo_unreachable",
] as const;

// One link between Ashlog and one GitHub account (CONTEXT.md: GitHub
// connection, ADR 0006). Install-wide, not per board. A token connection's
// personal access token is a channel-style secret: `token_box` (sealed) or
// `token_env` (an ASHLOG_SECRET_* variable); exactly one is set. `account`,
// `token_type`, `expires_at` and `repos` (a JSON array of owner/name) are what
// GitHub said about the token when it was last saved. An app connection (made
// with the manifest flow) has no token: it keeps the App's id, slug and page,
// its private key and webhook secret sealed, and once installed the
// installation id, page and granted permissions (JSON); `account` and `repos` are
// then the installation's. `write_back_*` are the write-back toggles, and
// `write_back_refused` a JSON list of those GitHub last refused for a missing permission.
export const githubConnections = sqliteTable("github_connections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: GITHUB_CONNECTION_KINDS }).notNull(),
  account: text("account").notNull(),
  tokenType: text("token_type", { enum: GITHUB_TOKEN_TYPES }),
  tokenBox: text("token_box"),
  tokenEnv: text("token_env"),
  expiresAt: text("expires_at"),
  repos: text("repos").notNull(),
  appId: integer("app_id"),
  appSlug: text("app_slug"),
  appUrl: text("app_url"),
  keyBox: text("key_box"),
  webhookSecretBox: text("webhook_secret_box"),
  installationId: integer("installation_id"),
  installationUrl: text("installation_url"),
  installationPermissions: text("installation_permissions"),
  writeBackComments: integer("write_back_comments", { mode: "boolean" }).notNull().default(false),
  writeBackStatuses: integer("write_back_statuses", { mode: "boolean" }).notNull().default(false),
  writeBackRefused: text("write_back_refused").notNull().default("[]"),
  webhookUrl: text("webhook_url"),
  webhookLastDelivery: text("webhook_last_delivery"),
  // Health, written by the poller (github-health.ts) and never touching
  // `updated_at`. The three failure columns are set together while it fails.
  lastSyncedAt: text("last_synced_at"),
  failingSince: text("failing_since"),
  failure: text("failure", { enum: GITHUB_FAILURES }),
  failureMessage: text("failure_message"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// The body of every webhook delivery an App connection accepted, as a SHA-256
// hash, so the same body sent again is dropped (ADR 0006). Rows older than
// REPLAY_KEEP_DAYS are pruned as new ones arrive.
export const githubWebhookDeliveries = sqliteTable(
  "github_webhook_deliveries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    connectionId: integer("connection_id")
      .notNull()
      .references(() => githubConnections.id, { onDelete: "cascade" }),
    bodyHash: text("body_hash").notNull(),
    receivedAt: text("received_at").notNull(),
  },
  (t) => [
    uniqueIndex("github_webhook_deliveries_body_unique").on(t.connectionId, t.bodyHash),
    index("github_webhook_deliveries_received_idx").on(t.connectionId, t.receivedAt),
  ],
);

// How syncing one repo goes, whichever boards watch it. `repo` is lowercase
// owner/name and `connection_id` the connection that last asked GitHub for it.
// `synced_at` outlives a broken connection: pull requests are "not synced since" it.
export const githubRepoSyncs = sqliteTable("github_repo_syncs", {
  repo: text("repo").primaryKey(),
  connectionId: integer("connection_id").notNull(),
  syncedAt: text("synced_at"),
  failure: text("failure", { enum: GITHUB_FAILURES }),
});

// A GitHub App manifest sent to GitHub and not yet converted (ADR 0006). The
// person's browser brings `state` back with GitHub's code; a state works once
// and only until `expires_at` (GitHub's codes last an hour).
export const githubAppManifests = sqliteTable("github_app_manifests", {
  state: text("state").primaryKey(),
  organization: text("organization"),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
});

// A repo a board follows (CONTEXT.md: Watched repo, ADR 0006). `repo` is
// owner/name as a connection reached it when it was watched. A board with
// watched repos has exactly one with `is_default` set: its default repo.
// `report_ci` is CI reporting (ADR 0016), on for at most one board per repo;
// `ci_ignore` is a JSON list of check-name globs it skips.
export const watchedRepos = sqliteTable(
  "watched_repos",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    repo: text("repo").notNull(),
    isDefault: integer("is_default", { mode: "boolean" }).notNull(),
    reportCi: integer("report_ci", { mode: "boolean" }).notNull().default(false),
    ciIgnore: text("ci_ignore").notNull().default("[]"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("watched_repos_board_repo_unique").on(t.boardId, sql`lower(${t.repo})`),
    uniqueIndex("watched_repos_report_ci_unique")
      .on(sql`lower(${t.repo})`)
      .where(sql`${t.reportCi} = 1`),
  ],
);

// What Ashlog last reported about one source of CI failures (CONTEXT.md: CI
// failure issue, ADR 0016): the dedup key is the board, `repo` (lowercase),
// branch or tag, and `source` (`workflow:<id>`, `check:<app>:<name>` or
// `status:<context>`). `issue_id` is the newest issue filed for it, open or
// not; a later one replaces it. `failed_sha` and `passed_sha` are the commits
// last reported, so each is reported once.
export const ciFailures = sqliteTable(
  "ci_failures",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: integer("board_id")
      .notNull()
      .references(() => boards.id),
    repo: text("repo").notNull(),
    refKind: text("ref_kind", { enum: ["branch", "tag"] }).notNull(),
    ref: text("ref").notNull(),
    source: text("source").notNull(),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    passing: integer("passing", { mode: "boolean" }).notNull(),
    failedSha: text("failed_sha").notNull(),
    passedSha: text("passed_sha"),
  },
  (t) => [
    uniqueIndex("ci_failures_source_unique").on(t.boardId, t.repo, t.refKind, t.ref, t.source),
  ],
);

// An issue's own repos list (CONTEXT.md: Repos), in the order a person set it.
// An issue with no rows inherits its parent's list, then the board's default
// repo. `repo` is owner/name as the board watched it; it stays when the board
// stops watching the repo, and reads then mark it unwatched.
export const issueRepos = sqliteTable(
  "issue_repos",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    repo: text("repo").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [uniqueIndex("issue_repos_issue_repo_unique").on(t.issueId, sql`lower(${t.repo})`)],
);

// Where a question stands (CONTEXT.md: Question, Answer, Withdrawn).
export const QUESTION_STATES = ["open", "answered", "withdrawn"] as const;

// A request for a person's decision on one issue (CONTEXT.md: Question, ADR
// 0004). `options` is JSON: 2-4 { label, consequence }; `recommended` is the
// label of one of them. An agent's question records its run.
export const questions = sqliteTable(
  "questions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    issueId: integer("issue_id")
      .notNull()
      .references(() => issues.id),
    question: text("question").notNull(),
    options: text("options").notNull(),
    recommended: text("recommended").notNull(),
    reason: text("reason").notNull(),
    context: text("context").notNull().default(""),
    state: text("state", { enum: QUESTION_STATES }).notNull().default("open"),
    actorKind: text("actor_kind", { enum: ACTOR_KINDS }).notNull(),
    actorId: text("actor_id").notNull(),
    runId: integer("run_id").references(() => runs.id),
    createdAt: text("created_at").notNull(),
    // Set when a person answers or withdraws it (CONTEXT.md: Answer, Withdrawn).
    closedBy: text("closed_by"),
    closedAt: text("closed_at"),
    /** The label of the option picked, or null for a free-text answer. */
    answerOption: text("answer_option"),
    answerText: text("answer_text"),
    answerCommentId: integer("answer_comment_id"),
    decisionNoteId: integer("decision_note_id"),
    withdrawReason: text("withdraw_reason"),
  },
  (t) => [index("questions_issue_id").on(t.issueId, t.id)],
);
