import { describe, expect, it } from "vitest";
import type { ServeFlags } from "./commands.ts";
import { DEFAULT_HOST, DEFAULT_PORT, resolveOptions as resolve } from "./options.ts";

const DB = "/data/ashlog.db";
const resolveOptions = (flags: ServeFlags, env: Record<string, string>) => resolve(flags, env, DB);

describe("resolveOptions", () => {
  it("defaults to loopback on the default port", () => {
    expect(resolveOptions({}, {})).toEqual({
      port: DEFAULT_PORT,
      hostname: DEFAULT_HOST,
      dbPath: DB,
      trustProxy: false,
      allowedOrigins: [],
    });
  });

  it("prefers flags over environment variables", () => {
    expect(resolveOptions({ port: "4000" }, { ASHLOG_PORT: "5000" }).port).toBe(4000);
    expect(resolveOptions({}, { ASHLOG_PORT: "5000", ASHLOG_HOST: "0.0.0.0" })).toEqual({
      port: 5000,
      hostname: "0.0.0.0",
      dbPath: DB,
      trustProxy: false,
      allowedOrigins: [],
    });
  });

  it("reads TLS files, the trusted-proxy switch and allowed origins", () => {
    const tls = resolveOptions({ "tls-cert": "c.pem", "tls-key": "k.pem" }, {});
    expect(tls.tls).toEqual({ cert: "c.pem", key: "k.pem" });
    expect(resolveOptions({ "trust-proxy": true }, {}).trustProxy).toBe(true);
    expect(resolveOptions({}, { ASHLOG_TRUST_PROXY: "1" }).trustProxy).toBe(true);
    const env = { ASHLOG_ALLOWED_ORIGINS: "https://a.example, https://b.example" };
    expect(resolveOptions({}, env).allowedOrigins).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(() => resolveOptions({ "tls-cert": "c.pem" }, {})).toThrow("--tls-key");
    expect(resolveOptions({}, { ASHLOG_PUBLIC_URL: "https://ashlog.example" }).publicUrl).toBe(
      "https://ashlog.example",
    );
  });

  it("rejects a port that is not a number in range", () => {
    expect(() => resolveOptions({ port: "abc" }, {})).toThrow("Invalid port");
    expect(() => resolveOptions({ port: "70000" }, {})).toThrow("Invalid port");
  });
});
