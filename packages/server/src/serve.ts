import {
  ephemeralSecretBox,
  issueSetupCode,
  loadSecretKey,
  openDatabase,
  type SecretBox,
  secretBox,
} from "@ashlog/core";
import { type ServerType, serve } from "@hono/node-server";
import { createApp } from "./app.ts";

export interface StartOptions {
  port: number;
  hostname: string;
  /** The SQLite file. Migrations run on start, after a backup copy when needed. */
  dbPath: string;
  /** Where ASHLOG_SECRET_KEY and channel secrets' env: references are read. */
  env?: Record<string, string | undefined>;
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
  const app = createApp({ db: database.db, channels: { box, env } });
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
