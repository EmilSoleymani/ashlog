/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

const API = process.env.ASHLOG_API ?? "http://127.0.0.1:3000";

/**
 * `pnpm dev` proxies every API path to the server. The prefixes come from the
 * committed openapi.json, so a new route needs no change here. A browser asking
 * for a page on one of them (a client route such as /questions) gets the SPA.
 */
function apiProxy(): Record<string, ProxyOptions> {
  const doc = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../openapi.json", import.meta.url)), "utf8"),
  ) as { paths: Record<string, unknown> };
  const prefixes = new Set(Object.keys(doc.paths).map((path) => path.split("/")[1]));
  prefixes.add("openapi.json");
  const pattern = `^/(${[...prefixes].map((p) => p?.replace(".", "\\.")).join("|")})(/|$|\\?)`;
  return {
    [pattern]: {
      target: API,
      bypass: (req) => {
        const path = (req.url ?? "").split("?")[0] ?? "";
        const isFile = path.slice(path.lastIndexOf("/") + 1).includes(".");
        const wantsPage = req.method === "GET" && req.headers.accept?.includes("text/html");
        return wantsPage && !isFile ? "/index.html" : undefined;
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { proxy: apiProxy() },
  test: { name: "web" },
});
