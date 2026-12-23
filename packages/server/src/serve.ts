import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import {
  checkListenAddress,
  createNotifier,
  ephemeralSecretBox,
  issueSetupCode,
  loadSecretKey,
  openDatabase,
  type SecretBox,
  secretBox,
  startPullRequestPoller,
  startSweeps,
} from "@ashlog/core";
import { type ServerType, serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { DEFAULT_WEB_ROOT } from "./web.ts";

export interface StartOptions {
  port: number;
  hostname: string;
  /** The SQLite file. Migrations run on start, after a backup copy when needed. */
  dbPath: string;
  /** PEM files: serve HTTPS. Needed to listen beyond loopback unless trustProxy is set. */
  tls?: { cert: string; key: string } | undefined;
  /** A proxy in front of Ashlog terminates TLS, so a non-loopback address is allowed. */
  trustProxy?: boolean | undefined;
  /** Browser origins allowed on /mcp besides loopback pages. */
  allowedOrigins?: readonly string[] | undefined;
  /** Where ASHLOG_SECRET_KEY and channel secrets' env: references are read. */
  env?: Record<string, string | undefined>;
  /** Where links in notifications and GitHub write-back point (ASHLOG_PUBLIC_URL); defaults to the listen address. */
  publicUrl?: string | undefined;
  /** The built SPA to serve at `/`; defaults to `packages/web/dist`. */
  webRoot?: string | undefined;
}

/** The key file for channel secrets: next to the database, so it is backed up with it. */
export function secretKeyPath(dbPath: string): string {
  return `${dbPath}.key`;
}

export interface StartedServer {
  url: string;
  backupPath: string | undefined;
  /** A one-time code for the first person token, made while none exists. Print it once. */
  setupCode: string | undefined;
  close: () => Promise<void>;
}

export function startServer(options: StartOptions): Promise<StartedServer> {
  const { tls } = options;
  checkListenAddress(options.hostname, { tls: tls !== undefined, trustProxy: options.trustProxy });
  const https = tls && {
    createServer: createHttpsServer,
    serverOptions: { cert: readFileSync(tls.cert), key: readFileSync(tls.key) },
  };
  const database = openDatabase(options.dbPath);
  const env = options.env ?? process.env;
  let box: SecretBox;
  try {
    box =
      options.dbPath === ":memory:"
        ? ephemeralSecretBox()
        : secretBox(loadSecretKey(secretKeyPath(options.dbPath), env));
  } catch (err) {
    database.close();
    return Promise.reject(err);
  }
  const channels = { box, env };
  const publicUrl =
    options.publicUrl ?? `${tls ? "https" : "http"}://${options.hostname}:${options.port}`;
  const notifier = createNotifier(database.db, channels, { publicUrl });
  const app = createApp({
    db: database.db,
    channels,
    notifier,
    allowedOrigins: options.allowedOrigins ?? [],
    webRoot: options.webRoot ?? DEFAULT_WEB_ROOT,
    trustProxy: options.trustProxy === true,
  });
  const setupCode = issueSetupCode(database.db);
  // Stale and dead runs are found by a timer in this process (ADR 0011).
  const stopSweeps = startSweeps(database.db, { notifier });
  // So is the pull request poller (ADR 0006), through every GitHub connection.
  const stopPoller = startPullRequestPoller(database.db, channels, { notifier, publicUrl });
  const stopTimers = async () => {
    stopSweeps();
    await stopPoller();
  };
  return new Promise((resolve, reject) => {
    let server: ServerType | undefined;
    const fail = (err: unknown) => {
      void stopTimers().finally(() => {
        database.close();
        reject(err);
      });
    };
    try {
      server = serve(
        { fetch: app.fetch, port: options.port, hostname: options.hostname, ...https },
        (info) => {
          const s = server as ServerType;
          resolve({
            url: `${tls ? "https" : "http"}://${options.hostname}:${info.port}`,
            backupPath: database.backupPath,
            setupCode,
            close: () =>
              new Promise<void>((done, failClose) => {
                s.close((err) => {
                  void stopTimers().finally(() => {
                    database.close();
                    if (err) failClose(err);
                    else done();
                  });
                });
                // Live update streams never end on their own; close them with the server.
                if ("closeAllConnections" in s) s.closeAllConnections();
              }),
          });
        },
      );
      server.on("error", fail);
    } catch (err) {
      fail(err);
    }
  });
}
