import { describe, expect, it } from "vitest";
import { agentProtocol } from "./agent-protocol.ts";
import { ERROR_CODES } from "./errors.ts";
import { checkListenAddress, checkOrigin, isLoopbackHost } from "./network.ts";

describe("isLoopbackHost", () => {
  it("knows loopback names and addresses", () => {
    for (const h of ["localhost", "app.localhost", "127.0.0.1", "127.8.0.1", "::1", "[::1]"]) {
      expect(isLoopbackHost(h), h).toBe(true);
    }
    for (const h of ["0.0.0.0", "::", "192.168.1.5", "example.com", "localhost.evil.com"]) {
      expect(isLoopbackHost(h), h).toBe(false);
    }
  });
});

describe("checkListenAddress", () => {
  it("allows loopback", () => {
    expect(() => checkListenAddress("127.0.0.1")).not.toThrow();
  });

  it("refuses any other address without TLS or a trusted proxy, saying what to do", () => {
    expect(() => checkListenAddress("0.0.0.0")).toThrow(/--trust-proxy/);
    expect(() => checkListenAddress("0.0.0.0", { tls: true })).not.toThrow();
    expect(() => checkListenAddress("0.0.0.0", { trustProxy: true })).not.toThrow();
  });
});

describe("checkOrigin", () => {
  it("passes callers without an Origin, loopback pages and allowed origins", () => {
    expect(() => checkOrigin(undefined)).not.toThrow();
    expect(() => checkOrigin("http://localhost:5173")).not.toThrow();
    expect(() => checkOrigin("http://127.0.0.1:3000")).not.toThrow();
    expect(() => checkOrigin("https://a.example", ["https://a.example"])).not.toThrow();
  });

  it("refuses other origins, including a rebound name and null", () => {
    for (const o of ["http://evil.example:3000", "null", "https://b.example"]) {
      expect(() => checkOrigin(o, ["https://a.example"]), o).toThrow(
        expect.objectContaining({ code: "origin_not_allowed" }),
      );
    }
  });
});

describe("agentProtocol", () => {
  it("covers each topic and every error code", () => {
    const text = agentProtocol();
    for (const topic of ["Runs", "Claiming", "What an agent may change", "Hand back"]) {
      expect(text).toContain(`## ${topic}`);
    }
    for (const topic of ["Questions", "Model tiers", "Errors"])
      expect(text).toContain(`## ${topic}`);
    for (const code of Object.keys(ERROR_CODES)) expect(text).toContain(`\`${code}\``);
  });
});
