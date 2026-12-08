import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

describe("GET /health", () => {
  it("returns ok with the version", async () => {
    const res = await createApp().request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", version: expect.any(String) });
  });
});
