import { type Database, schemaVersion } from "./db/index.ts";
import { VERSION } from "./version.ts";

export interface Health {
  status: "ok";
  version: string;
  schemaVersion: number;
}

export function getHealth(db: Database): Health {
  return { status: "ok", version: VERSION, schemaVersion: schemaVersion(db) };
}
