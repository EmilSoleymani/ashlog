import { createTestDatabase, latestSchemaVersion } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

describe("GET /health", () => {
  it("returns ok with the version and schema version", async () => {
    const res = await createApp({ db: createTestDatabase() }).request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      version: expect.any(String),
      schemaVersion: latestSchemaVersion(),
    });
  });
});
