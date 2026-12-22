## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for emilsoleymani/ashlog. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the default label names: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `CONTEXT.md` and `docs/adr/`. See `docs/agents/domain.md`.

## Building Ashlog

- Stack and layout: ADR 0011. pnpm workspace under `packages/`: `core` (every rule lives here), `server` (Hono HTTP, later MCP), `web` (React), `cli` (the `ashlog` command). Node 26 runs the TypeScript sources directly (type stripping), so relative imports keep their `.ts` extension and only erasable syntax is allowed (no enums, no namespaces, no parameter properties).
- Commands: `pnpm install`, `pnpm check` (Biome, typecheck, Vitest), `pnpm build`, `pnpm start` (serves the API and the built SPA on 127.0.0.1:3000), `pnpm dev` (the API plus Vite on :5173, proxying API paths), `pnpm openapi` (regenerates the committed `openapi.json`; a test fails when it drifts), `pnpm format`.
- A `Stop` hook runs Biome, typecheck and Vitest before a turn ends and blocks it until they pass.
- Auth is deny-by-default (ADR 0009): every route needs an API token except `PUBLIC_ROUTES` in `packages/server/src/app.ts` and the SPA's files (`WEB_PUBLIC_ROUTES` in `packages/server/src/web.ts`), and a test fails if any other route answers without one. New routes need no auth code; server tests use `testApp()` from `packages/server/src/test-app.ts`. Writes are every method but GET, HEAD and OPTIONS, so read-only tokens are refused on them automatically.
- Build task runs follow `docs/agents/build-loop.md`. When you write or groom a ticket, suggest `auto-merge` to the owner if it meets the bar in `docs/agents/auto-merge.md`; only the owner decides.
