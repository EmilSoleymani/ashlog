import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { MiddlewareHandler } from "hono";

/** Where `pnpm build` puts the web package's SPA, seen from this file. */
export const DEFAULT_WEB_ROOT = fileURLToPath(new URL("../../web/dist", import.meta.url));

/**
 * The web UI's routes: the only public ones besides PUBLIC_ROUTES (ADR 0009).
 * They answer GET and HEAD only. A request for a built file gets that file. A
 * browser asking for a page (`Accept: text/html`, no file extension) on any
 * other path gets `index.html`, and the SPA routes it. Every other request,
 * including unknown paths asked for as JSON, goes on to the API and its auth.
 */
export const WEB_PUBLIC_ROUTES = [
  "GET /assets/*",
  "GET /favicon.ico",
  "GET /* with Accept: text/html (the SPA's index.html)",
] as const;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

interface WebFile {
  body: Uint8Array<ArrayBuffer>;
  type: string;
  /** Vite fingerprints everything under assets/, so those never change. */
  immutable: boolean;
}

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

/**
 * Loads every built file into memory once, keyed by URL path. Only these exact
 * paths are served, so a request can never reach outside the folder.
 */
export function loadWebFiles(root: string): Map<string, WebFile> | undefined {
  if (!existsSync(join(root, "index.html"))) return undefined;
  const files = new Map<string, WebFile>();
  for (const path of listFiles(root)) {
    const url = `/${relative(root, path).split(sep).join("/")}`;
    files.set(url, {
      body: new Uint8Array(readFileSync(path)),
      type: CONTENT_TYPES[extname(path)] ?? "application/octet-stream",
      immutable: url.startsWith("/assets/"),
    });
  }
  return files;
}

function wantsPage(accept: string | undefined, path: string): boolean {
  const last = path.slice(path.lastIndexOf("/") + 1);
  return (accept ?? "").includes("text/html") && !last.includes(".");
}

/** Serves the SPA ahead of auth; does nothing when the web package is not built. */
export function webHandler(root: string): MiddlewareHandler {
  const files = loadWebFiles(root);
  return async (c, next) => {
    // Hono answers HEAD with this response minus its body.
    if (!files || (c.req.method !== "GET" && c.req.method !== "HEAD")) return next();
    const path = c.req.path;
    const file =
      files.get(path) ??
      (wantsPage(c.req.header("accept"), path) ? files.get("/index.html") : undefined);
    if (!file) return next();
    const cache = file.immutable ? "public, max-age=31536000, immutable" : "no-cache";
    return c.body(file.body, 200, {
      "content-type": file.type,
      "cache-control": cache,
    });
  };
}
