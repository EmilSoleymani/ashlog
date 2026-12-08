import { type ServerType, serve } from "@hono/node-server";
import { createApp } from "./app.ts";

export interface StartOptions {
  port: number;
  hostname: string;
}

export interface StartedServer {
  url: string;
  close: () => Promise<void>;
}

export function startServer(options: StartOptions): Promise<StartedServer> {
  const app = createApp();
  return new Promise((resolve, reject) => {
    let server: ServerType | undefined;
    try {
      server = serve(
        { fetch: app.fetch, port: options.port, hostname: options.hostname },
        (info) => {
          const s = server as ServerType;
          resolve({
            url: `http://${options.hostname}:${info.port}`,
            close: () =>
              new Promise<void>((done, fail) => s.close((err) => (err ? fail(err) : done()))),
          });
        },
      );
      server.on("error", reject);
    } catch (err) {
      reject(err);
    }
  });
}
