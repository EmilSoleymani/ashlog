import { describe, expect, it } from "vitest";
import { DEFAULT_HOST, DEFAULT_PORT, resolveOptions } from "./options.ts";

describe("resolveOptions", () => {
  it("defaults to loopback on the default port", () => {
    expect(resolveOptions({}, {})).toEqual({ port: DEFAULT_PORT, hostname: DEFAULT_HOST });
  });

  it("prefers flags over environment variables", () => {
    expect(resolveOptions({ port: "4000" }, { ASHLOG_PORT: "5000" }).port).toBe(4000);
    expect(resolveOptions({}, { ASHLOG_PORT: "5000", ASHLOG_HOST: "0.0.0.0" })).toEqual({
      port: 5000,
      hostname: "0.0.0.0",
    });
  });

  it("rejects a port that is not a number in range", () => {
    expect(() => resolveOptions({ port: "abc" }, {})).toThrow("Invalid port");
    expect(() => resolveOptions({ port: "70000" }, {})).toThrow("Invalid port");
  });
});
