import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { checkListenAddress, issueSetupCode, openDatabase } from "@ashlog/core";
import { type ServerType, serve } from "@hono/node-server";
import { createApp } from "./app.ts";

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
  const app = createApp({ db: database.db, allowedOrigins: options.allowedOrigins ?? [] });
  const setupCode = issueSetupCode(database.db);
  return new Promise((resolve, reject) => {
    let server: ServerType | undefined;
    const fail = (err: unknown) => {
      database.close();
      reject(err);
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
              new Promise<void>((done, failClose) =>
                s.close((err) => {
                  database.close();
                  if (err) failClose(err);
                  else done();
                }),
              ),
          });
        },
      );
      server.on("error", fail);
    } catch (err) {
      fail(err);
    }
  });
}
