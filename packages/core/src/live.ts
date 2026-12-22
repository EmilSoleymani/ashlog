// Live updates (ADR 0011): every recorded change is published here, and the
// server streams it to the boards' open pages as Server-Sent Events. Events are
// hints to refetch, not data: a listener that misses one loses nothing but speed.
import { eq } from "drizzle-orm";
import type { ActivityAction } from "./activity.ts";
import type { Database } from "./db/index.ts";
import { boards, issues } from "./db/schema.ts";

/** The named events a board's stream sends. */
export const LIVE_EVENTS = [
  "board.changed",
  "column.changed",
  "issue.changed",
  "label.changed",
  "comment.added",
  "comment.changed",
  "epic_note.changed",
  "channel.changed",
  "question.changed",
  "run.changed",
] as const;
export type LiveEventName = (typeof LIVE_EVENTS)[number];

export interface LiveEvent {
  event: LiveEventName;
  /** The board the change happened on; null for changes every board shows (runs). */
  boardKey: string | null;
  /** The issue's current key, when the change was to an issue. */
  issueKey: string | null;
}

/** What one recorded change announces, before its keys are looked up. */
export interface Change {
  event: LiveEventName;
  boardId: number | null;
  issueId?: number | undefined;
}

/** A run started, ended, went stale or died: the roster every board shows changed. */
export const RUN_CHANGED: Change = { event: "run.changed", boardId: null };

type Listener = (event: LiveEvent) => void;

interface Feed {
  listeners: Set<Listener>;
  pending: Change[];
}

const feeds = new WeakMap<Database, Feed>();

function feedOf(db: Database): Feed {
  let feed = feeds.get(db);
  if (!feed) {
    feed = { listeners: new Set(), pending: [] };
    feeds.set(db, feed);
  }
  return feed;
}

/** The event an activity entry announces. */
export function liveEventFor(action: ActivityAction): LiveEventName {
  if (action === "comment.added") return "comment.added";
  if (action === "comment.edited") return "comment.changed";
  // A pull request shows on its issues, so their pages refetch.
  if (action.startsWith("pull_request.")) return "issue.changed";
  const kind = action.slice(0, action.indexOf("."));
  return `${kind}.changed` as LiveEventName;
}

/** Pull requests on any board may have become, or stopped being, not synced. */
export const SYNC_CHANGED: Change = { event: "board.changed", boardId: null };

/** Calls `listener` with every change published on this database. Returns the unsubscribe. */
export function onLiveEvent(db: Database, listener: Listener): () => void {
  const feed = feedOf(db);
  feed.listeners.add(listener);
  return () => feed.listeners.delete(listener);
}

/**
 * Announces a change. The only place events start: recordActivity and the run
 * writes call it. Delivery waits for the current synchronous write, so its
 * transaction has committed before anyone refetches; same changes in one write
 * are sent once.
 */
export function publishChange(db: Database, change: Change): void {
  const feed = feeds.get(db);
  if (!feed || feed.listeners.size === 0) return;
  if (feed.pending.length === 0) queueMicrotask(() => deliver(db, feed));
  feed.pending.push(change);
}

function deliver(db: Database, feed: Feed): void {
  const changes = feed.pending;
  feed.pending = [];
  const seen = new Set<string>();
  for (const change of changes) {
    const event = resolve(db, change);
    const id = `${event.event} ${event.boardKey} ${event.issueKey}`;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const listener of feed.listeners) {
      try {
        listener(event);
      } catch {
        // One broken stream must not stop the others.
      }
    }
  }
}

function resolve(db: Database, change: Change): LiveEvent {
  let boardKey: string | null = null;
  let issueKey: string | null = null;
  if (change.issueId !== undefined) {
    const row = db
      .select({ key: boards.key, number: issues.number })
      .from(issues)
      .innerJoin(boards, eq(boards.id, issues.boardId))
      .where(eq(issues.id, change.issueId))
      .get();
    if (row) {
      boardKey = row.key;
      issueKey = `${row.key}-${row.number}`;
    }
  }
  if (boardKey === null && change.boardId !== null) {
    boardKey =
      db.select({ key: boards.key }).from(boards).where(eq(boards.id, change.boardId)).get()?.key ??
      null;
  }
  return { event: change.event, boardKey, issueKey };
}
