import { describe, expect, it } from "vitest";
import { createTestDatabase, getHealth, latestSchemaVersion, VERSION } from "./index.ts";

describe("getHealth", () => {
  it("reports ok, the package version and the schema version", () => {
    expect(getHealth(createTestDatabase())).toEqual({
      status: "ok",
      version: VERSION,
      schemaVersion: latestSchemaVersion(),
    });
  });
});
