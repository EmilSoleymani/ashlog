# One Node process on Hono, node:sqlite and Drizzle, with HTTP and MCP sharing one core

Ashlog has to install with one command on macOS, Windows and Linux, keep one schema for validation, types and OpenAPI, and be easy for unattended agents to test. So the stack is (versions checked 2026-12-06, see the backend, drag-and-drop, MCP and install research):

- **Runtime:** Node.js, developed on 26 LTS, `engines` set to `>=24.15` (the first 24.x where `node:sqlite` is a release candidate). We rejected Bun as the runtime because SQLite behaves differently per OS there and fewer agents know its failure modes. It stays an option for single binaries later.
- **Server:** Hono 4 with `@hono/zod-openapi` and Zod 4. One route definition validates the request, types the handler and the typed client, and produces the OpenAPI 3.1 document. A committed `openapi.json` is checked against the generated one in tests. Hono 5 (rc) is a later upgrade ticket. We rejected Fastify 5 + Zod type provider (more plugin concepts, younger type provider) and tRPC (RPC-first, a poor fit for a REST API others call).
- **Database:** `node:sqlite` (built in, no native addon, so `npx` never compiles) with Drizzle ORM 1.0 RC pinned to an exact version. Drizzle tables produce Zod schemas through `drizzle-orm/zod`, and `drizzle-kit` writes plain SQL migrations to commit. Migrations run at startup after a copy of the `.db` file is saved next to it. All database access sits behind one module, so falling back to `better-sqlite3` + Drizzle 0.45 stable is a contained change if either RC hurts.
- **MCP:** the official TypeScript SDK v2 (`@modelcontextprotocol/server`) mounted at `/mcp` in the same process.
- **One core, two doors:** HTTP routes and MCP workflow tools both call one in-process **core** that holds every rule (claims, the held-issue limit, readiness, error codes). MCP never calls the HTTP API over loopback: one auth check, one activity log and one error list (ADR 0010). The `ashlog mcp` stdio shim is the exception, as it runs as its own process and forwards to the server's `/mcp` with a token.
- **Web UI:** Vite 8, React 19, TypeScript, Tailwind with shadcn/ui, TanStack Query for server state and TanStack Router for typed routes and search params. Drag and drop uses `@dnd-kit/react` 0.5.x pinned, each epic-by-status cell a sortable group, with a "Move to…" menu as the non-drag path. The UI calls the API through Hono's typed client.
- **Live updates:** Server-Sent Events, one stream per open board, with named events (`issue.changed`, `run.changed` and so on) that make the UI invalidate its TanStack Query caches. We rejected polling (slow or wasteful) and WebSockets (two-way is unneeded and adds a library).
- **Background work** (GitHub polling, stale and dead expiry, notification retries) runs as timers inside the same process. There is no job queue or separate worker.
- **Crypto:** `node:crypto` only: AES-256-GCM for secrets (ADR 0005), SHA-256 hashes for API tokens (long random values, so a slow hash adds nothing).
- **Repo:** a pnpm workspace with `core` (domain and database), `server` (HTTP and MCP), `web` (React) and `cli`, published as one `ashlog` npm package that bundles the built UI. The package seams keep parallel loops out of each other's internals.
- **Tooling:** TypeScript strict, ESM only, Biome for lint and format, Vitest for unit and API tests (`app.request()` and an in-memory database, no port), Playwright on Chromium for end-to-end tests.

## Consequences

- One process serves the API, the built SPA, SSE and `/mcp`. Install and run follow the install research: `npx ashlog`, an official Docker image with a `/data` volume, OS-standard data folders, loopback by default (ADR 0009).
- Exact pins on Drizzle and dnd-kit mean upgrades are deliberate tickets, never drive-by changes in a loop's PR.
- `node:sqlite` imports live in one file, because the class name differs between Node lines.
- The core is the only place a rule may live. A rule found in a route handler or a tool handler is a bug.
