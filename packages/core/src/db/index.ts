import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import {
  appliedMigrationCount,
  applyMigrations,
  backupTo,
  closeSqlite,
  type Database,
  MEMORY,
  openSqlite,
} from "./sqlite.ts";

export { type Database, transact } from "./sqlite.ts";

const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../migrations", import.meta.url));

/** The number of migrations this build of Ashlog knows about. */
export function latestSchemaVersion(): number {
  return readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).length;
}

/** The number of migrations applied to this database. */
export function schemaVersion(db: Database): number {
  return appliedMigrationCount(db);
}

export interface OpenedDatabase {
  db: Database;
  /** Where the pre-migration copy was written, when one was needed. */
  backupPath: string | undefined;
  close: () => void;
}

/**
 * Opens the database file for a server start. When the file already exists and
 * has migrations pending, a copy is saved next to it before they run.
 */
export function openDatabase(path: string, now: Date = new Date()): OpenedDatabase {
  const existed = path !== MEMORY && existsSync(path);
  const db = openSqlite(path);
  let backupPath: string | undefined;
  try {
    const from = schemaVersion(db);
    if (existed && from < latestSchemaVersion()) {
      backupPath = `${path}.v${from}-${now.toISOString().replace(/[:.]/g, "-")}.bak`;
      backupTo(db, backupPath);
    }
    applyMigrations(db, MIGRATIONS_FOLDER);
  } catch (err) {
    closeSqlite(db);
    throw err;
  }
  return { db, backupPath, close: () => closeSqlite(db) };
}

/** A fresh in-memory database with every migration applied, for tests. */
export function createTestDatabase(): Database {
  return openDatabase(MEMORY).db;
}
