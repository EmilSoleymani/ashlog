import { type Database, getBoard, LIVE_EVENTS, onLiveEvent } from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import { ErrorSchema, newRouter } from "../errors.ts";

/** A comment line this often keeps proxies from closing a quiet stream. */
export const HEARTBEAT_MS = 25_000;
/** How long a browser waits before reconnecting after a drop. */
export const RETRY_MS = 2_000;

const eventsRoute = createRoute({
  method: "get",
  path: "/boards/{key}/events",
  summary: "Live updates: a Server-Sent Events stream of the board's changes",
  description:
    "Each change to the board, its columns, labels, issues, comments, epic notes, channels " +
    "or questions sends one named event, whoever made it and however (HTTP or MCP); runs " +
    `starting, ending, going stale or dying send run.changed on every board. Events: ` +
    `${LIVE_EVENTS.join(", ")}. Each event's data is JSON: {"issueKey": "ASH-12" or null}. ` +
    "Events say what to refetch, not what changed; a client that reconnects refetches " +
    `everything it shows. A comment line every ${HEARTBEAT_MS / 1000} s keeps the stream ` +
    `open, and the stream asks browsers to reconnect after ${RETRY_MS / 1000} s.`,
  request: {
    params: z.object({
      key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
    }),
  },
  responses: {
    200: {
      description: "The open stream",
      content: { "text/event-stream": { schema: z.string() } },
    },
    404: {
      description: "No such board (not_found)",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

export function liveRoutes(db: Database, { heartbeatMs = HEARTBEAT_MS } = {}) {
  return newRouter().openapi(eventsRoute, (c) => {
    const board = getBoard(db, c.req.valid("param").key);
    const response = streamSSE(c, async (stream) => {
      await stream.write(`retry: ${RETRY_MS}\n: connected\n\n`);
      const stop = onLiveEvent(db, (e) => {
        if (e.boardKey !== null && e.boardKey !== board.key) return;
        void stream.writeSSE({ event: e.event, data: JSON.stringify({ issueKey: e.issueKey }) });
      });
      const timer = setInterval(() => void stream.write(": heartbeat\n\n"), heartbeatMs);
      await new Promise<void>((done) => stream.onAbort(done));
      clearInterval(timer);
      stop();
    });
    // The stream is text, which the typed route cannot describe.
    return response as unknown as ReturnType<typeof c.text<string, 200>>;
  });
}
