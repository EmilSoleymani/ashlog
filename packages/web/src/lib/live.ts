import type { LiveEventName } from "@ashlog/core";
import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

/** The query keys (prefixes) an event makes stale, on the board whose stream sent it. */
export function staleKeys(
  event: LiveEventName,
  board: string,
  issueKey: string | null,
): QueryKey[] {
  const issue: QueryKey = issueKey ? ["issues", issueKey.toUpperCase()] : ["issues"];
  switch (event) {
    case "board.changed":
      // Also sent to every board when a GitHub connection breaks or recovers.
      return [["boards"], ["issues"], ["github"], ["needs-rework"]];
    case "column.changed":
      return [["boards"], ["issues"], ["needs-rework"]];
    case "issue.changed":
      return [["boards", board], ["issues"], ["search"], ["roster"], ["needs-rework"]];
    case "label.changed":
      return [["boards", board], ["label-colors"], ["issues"]];
    case "comment.added":
    case "comment.changed":
      return [issue];
    case "epic_note.changed":
      return [issue, ["boards", board]];
    case "channel.changed":
      return [["boards", board]];
    case "question.changed":
      return [["questions"], issue, ["boards", board]];
    case "run.changed":
      return [["roster"], ["boards", board]];
  }
}

/** The events a board's stream sends; the core's LIVE_EVENTS, kept here for the browser. */
const EVENTS: readonly LiveEventName[] = [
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
];

/** What `connectLive` needs from EventSource, so tests can pass a fake. */
export interface LiveSource {
  readyState: number;
  onopen: ((e: Event) => void) | null;
  onerror: ((e: Event) => void) | null;
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void): void;
  close(): void;
}

export interface LiveOptions {
  /** Marks queries stale; `undefined` means every query. */
  invalidate: (keys: QueryKey[] | undefined) => void;
  open?: (url: string) => LiveSource;
  /** How long to wait before opening a new stream after the browser gave up on one. */
  retryMs?: number;
  /** Events this close together refetch once. */
  batchMs?: number;
}

const CLOSED = 2;

/**
 * Listens to a board's live updates and marks the matching queries stale. The
 * browser reconnects a dropped stream by itself; when it gives up (a refused
 * answer, say after a server restart), a new stream opens after `retryMs`. After
 * any reconnect every query refetches, since changes in the gap were missed.
 * Returns the function that stops listening.
 */
export function connectLive(board: string, options: LiveOptions): () => void {
  const {
    invalidate,
    open = (url) => new EventSource(url, { withCredentials: true }),
    retryMs = 5_000,
    batchMs = 100,
  } = options;
  const url = `/boards/${encodeURIComponent(board)}/events`;
  let source: LiveSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let batch: ReturnType<typeof setTimeout> | undefined;
  let pending: QueryKey[] = [];
  let dropped = false;
  let stopped = false;

  const flush = () => {
    batch = undefined;
    const keys = pending;
    pending = [];
    invalidate(keys);
  };

  const connect = () => {
    const s = open(url);
    source = s;
    s.onopen = () => {
      if (!dropped) return;
      dropped = false;
      invalidate(undefined);
    };
    s.onerror = () => {
      dropped = true;
      if (s.readyState !== CLOSED || stopped) return;
      s.close();
      retry = setTimeout(connect, retryMs);
    };
    for (const event of EVENTS) {
      s.addEventListener(event, (e) => {
        let issueKey: string | null = null;
        try {
          issueKey = (JSON.parse(e.data) as { issueKey: string | null }).issueKey;
        } catch {
          // An event without data still says what to refetch.
        }
        pending.push(...staleKeys(event, board, issueKey));
        batch ??= setTimeout(flush, batchMs);
      });
    }
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(batch);
    source?.close();
  };
}

/** Keeps the open board's queries fresh while the app shows it (ADR 0011: live updates). */
export function useLiveUpdates(board: string | undefined): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!board) return;
    return connectLive(board, {
      invalidate: (keys) => {
        if (keys === undefined) return void client.invalidateQueries();
        const seen = new Set<string>();
        for (const queryKey of keys) {
          const id = JSON.stringify(queryKey);
          if (seen.has(id)) continue;
          seen.add(id);
          void client.invalidateQueries({ queryKey });
        }
      },
    });
  }, [board, client]);
}
