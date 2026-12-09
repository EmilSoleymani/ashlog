import { issueSetupCode, openDatabase } from "@ashlog/core";
import { type ServerType, serve } from "@hono/node-server";
import { createApp } from "./app.ts";

export interface StartOptions {
  port: number;
  hostname: string;
  /** The SQLite file. Migrations run on start, after a backup copy when needed. */
  dbPath: string;
}

export interface StartedServer {
  url: string;
  backupPath: string | undefined;
  /** A one-time code for the first person token, made while none exists. Print it once. */
  setupCode: string | undefined;
  close: () => Promise<void>;
}

export function startServer(options: StartOptions): Promise<StartedServer> {
  const database = openDatabase(options.dbPath);
  const app = createApp({ db: database.db });
  const setupCode = issueSetupCode(database.db);
  return new Promise((resolve, reject) => {
    let server: ServerType | undefined;
    const fail = (err: unknown) => {
      database.close();
      reject(err);
    };
    try {
      server = serve(
        { fetch: app.fetch, port: options.port, hostname: options.hostname },
        (info) => {
          const s = server as ServerType;
          resolve({
            url: `http://${options.hostname}:${info.port}`,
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
