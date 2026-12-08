import { sqliteTable, text } from "drizzle-orm/sqlite-core";

// Key-value facts about this Ashlog instance. The first migration creates it so
// every database has a schema version from its first start.
export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
