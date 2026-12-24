import { existsSync, mkdirSync } from "node:fs";
import { posix, win32 } from "node:path";
import { MEMORY } from "./db/sqlite.ts";

// Where Ashlog keeps its data (ADR 0011): one folder in the operating system's
// standard place, holding the database with its key file and backups beside it.

const DATABASE_FILE = "ashlog.db";

/** The machine Ashlog runs on, passed in so every platform's paths can be tested. */
export interface DataHost {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** The user's home folder. */
  home: string;
  /** The folder Ashlog was started from. */
  cwd: string;
}

export interface DataChoice {
  /** `--data`: the folder to keep the data in. */
  data?: string | undefined;
  /** `--db`: an exact database file, which wins over any folder. */
  db?: string | undefined;
}

export interface DataLocation {
  dbPath: string;
  /** The data folder; undefined when an exact database file was named. */
  folder: string | undefined;
  /** What startup prints about where the data is. */
  messages: string[];
}

function pathsOf(platform: NodeJS.Platform) {
  return platform === "win32" ? win32 : posix;
}

/** The operating system's standard folder for Ashlog's data. */
export function defaultDataFolder({ platform, env, home }: Omit<DataHost, "cwd">): string {
  const { isAbsolute, join } = pathsOf(platform);
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "ashlog");
  }
  if (platform === "darwin") return join(home, "Library", "Application Support", "ashlog");
  // The XDG spec says to ignore a relative path.
  const xdg = env.XDG_DATA_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, ".local", "share"), "ashlog");
}

/**
 * Finds the database: `--db`, `ASHLOG_DB`, then `ashlog.db` in the data folder,
 * which is `--data`, `ASHLOG_DATA_DIR` or the default. Only looks, never writes.
 */
export function resolveDataLocation(choice: DataChoice, host: DataHost): DataLocation {
  const { env, cwd } = host;
  const { join, resolve } = pathsOf(host.platform);
  const file = choice.db || env.ASHLOG_DB;
  if (file) {
    const shown = file === MEMORY ? file : resolve(cwd, file);
    return { dbPath: file, folder: undefined, messages: [`Database: ${shown}`] };
  }
  const chosen = choice.data || env.ASHLOG_DATA_DIR;
  const folder = chosen ? resolve(cwd, chosen) : defaultDataFolder(host);
  const dbPath = join(folder, DATABASE_FILE);
  const messages = [`Data folder: ${folder}`];
  // Earlier versions kept the database in the folder they were started from.
  if (!chosen && !existsSync(dbPath) && existsSync(join(cwd, DATABASE_FILE))) {
    messages.push(
      "Found ./ashlog.db from an earlier version. To keep using it, move it and " +
        `./ashlog.db.key into ${folder}, or start with --db ./ashlog.db.`,
    );
  }
  return { dbPath, folder, messages };
}

/**
 * Makes the data folder when it is missing, readable by its owner only (Windows
 * ignores the mode). A folder that already exists keeps its permissions.
 */
export function ensureDataFolder(folder: string): void {
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new Error(
      `Could not make the data folder ${folder} (${(err as Error).message}). ` +
        "Choose another with --data or ASHLOG_DATA_DIR.",
    );
  }
}
