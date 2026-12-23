import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase } from "@ashlog/core";
import { afterAll, describe, expect, it } from "vitest";
import { createApp, PUBLIC_ROUTES } from "./app.ts";
import { testApp } from "./test-app.ts";
import { WEB_PUBLIC_ROUTES } from "./web.ts";

const root = mkdtempSync(join(tmpdir(), "ashlog-web-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), "<!doctype html><title>Ashlog</title>");
writeFileSync(join(root, "assets", "index-abc123.js"), "console.log(1)");
writeFileSync(join(root, "favicon.ico"), "ico");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const page = { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } };
const json = { headers: { accept: "application/json" } };

describe("serving the SPA", () => {
  const app = createApp({ db: createTestDatabase(), webRoot: root });

  it("the web routes are the only public ones besides PUBLIC_ROUTES", () => {
    expect(PUBLIC_ROUTES).toEqual([
      "GET /health",
      "POST /setup/token",
      "POST /session",
      "POST /github/webhooks",
    ]);
    expect(WEB_PUBLIC_ROUTES).toEqual([
      "GET /assets/*",
      "GET /favicon.ico",
      "GET /* with Accept: text/html (the SPA's index.html)",
    ]);
  });

  it("serves index.html at / without a token", async () => {
    const res = await app.request("/", page);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.text()).toContain("<title>Ashlog</title>");
  });

  it("serves index.html for a deep link, so the SPA routes it", async () => {
    const res = await app.request("/b/ASH/list", page);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Ashlog</title>");
  });

  it("serves built assets without a token, cached for good", async () => {
    const res = await app.request("/assets/index-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(await res.text()).toBe("console.log(1)");
    expect((await app.request("/favicon.ico")).status).toBe(200);
  });

  it("answers HEAD for a page with no body", async () => {
    const res = await app.request("/", { method: "HEAD", ...page });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("does not serve files that were not built", async () => {
    for (const path of ["/assets/missing.js", "/assets/../package.json", "/%2e%2e/package.json"]) {
      const res = await app.request(path, page);
      expect(res.status, path).toBe(401);
      expect(await res.json(), path).toMatchObject({ code: "unauthorized" });
    }
  });

  it("unknown API-style paths still answer JSON errors", async () => {
    const res = await app.request("/no-such-route", json);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "unauthorized" });
    const authed = testApp(createTestDatabase(), { webRoot: root });
    const missing = await authed.request("/boards/NOPE/nothing", json);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });
  });

  it("API routes still need a token, and answer JSON with one", async () => {
    expect((await app.request("/boards", json)).status).toBe(401);
    expect((await app.request("/openapi.json", page)).status).toBe(401);
    expect((await app.request("/boards", { method: "POST", ...page })).status).toBe(401);
    const authed = testApp(createTestDatabase(), { webRoot: root });
    const res = await authed.request("/boards", json);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const health = await app.request("/health", json);
    expect(await health.json()).toMatchObject({ status: "ok" });
  });

  it("serves only the API when the web package is not built", async () => {
    const bare = createApp({ db: createTestDatabase(), webRoot: join(root, "nope") });
    expect((await bare.request("/", page)).status).toBe(401);
  });
});
