// The only file that imports node:sqlite: its class names differ between Node
// lines (ADR 0011), so swapping drivers stays a one-file change.
import { DatabaseSync } from "node:sqlite";
import { drizzle, type NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

export type Database = NodeSQLiteDatabase & { $client: DatabaseSync };

export const MEMORY = ":memory:";

/**
 * Runs `fn` in a transaction, or inside the caller's when one is already open (SQLite has no
 * nested BEGIN), so a write can be one step of a larger all-or-nothing write.
 */
export function transact<T>(db: Database, fn: () => T): T {
  return db.$client.isTransaction ? fn() : (db.transaction(fn as never) as T);
}

export function openSqlite(path: string): Database {
  // Another connection's write lock is waited on for up to 5 s, not failed at once.
  const client = new DatabaseSync(path, { timeout: 5000 });
  client.exec("PRAGMA foreign_keys = ON");
  if (path !== MEMORY) client.exec("PRAGMA journal_mode = WAL");
  return drizzle({ client }) as Database;
}

export function applyMigrations(db: Database, migrationsFolder: string): void {
  migrate(db, { migrationsFolder, migrationsTable: MIGRATIONS_TABLE });
}

export const MIGRATIONS_TABLE = "__drizzle_migrations";

export function appliedMigrationCount(db: Database): number {
  const table = db.$client
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(MIGRATIONS_TABLE);
  if (!table) return 0;
  const row = db.$client.prepare(`SELECT count(*) AS n FROM ${MIGRATIONS_TABLE}`).get() as {
    n: number;
  };
  return Number(row.n);
}

export function backupTo(db: Database, target: string): void {
  db.$client.prepare("VACUUM INTO ?").run(target);
}

export function closeSqlite(db: Database): void {
  db.$client.close();
}
