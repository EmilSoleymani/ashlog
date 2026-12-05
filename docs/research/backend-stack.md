# Backend stack: one schema for validation, types and OpenAPI

Research ticket. Checked 2026-12-05. Versions come from the npm registry and official docs on that date.

## Answer

**Recommended:** Node.js 26 LTS + Hono 4 + `@hono/zod-openapi` (Zod 4) + `node:sqlite` + Drizzle ORM 1.0 RC (exact version pinned) with `drizzle-kit` SQL migrations + Vitest.

- **One source of truth:** You write each route once with `createRoute` and Zod schemas. That one definition validates requests, types the handler and the typed client, and produces the OpenAPI 3.1 document through `app.getOpenAPI31Document()` [S3, S4]. Drizzle table definitions can produce Zod schemas through `drizzle-orm/zod`, so row shapes are not written twice [S10].
- **OpenAPI file in the repo:** A `pnpm gen:openapi` script writes `openapi.json` from `getOpenAPI31Document()`. A Vitest test fails when the committed file differs from what the script would write. Overnight runs then cannot let the spec drift silently.
- **Easy for agents to test:** `app.request()` runs a request against the app in-process, with no port and no server [S6]. `new Database(':memory:')` gives each test a fresh database [S7].
- **macOS and Windows:** `node:sqlite` is built into Node, so no native addon is compiled at install time [S7]. Hono and Zod are pure TypeScript.
- **Risks to accept:**
  - `node:sqlite` is "1.2 Release candidate" on Node 24.15+/26. It is marked stable only in the v27 alpha line [S7, S8].
  - Drizzle's `node-sqlite` driver and `drizzle-orm/zod` are documented against the 1.0 RC (rc.6, 2026-11-20). The npm `latest` tag is still 0.45.4 [S9, S10, S11].
  - Mitigation: pin exact versions and keep all database access behind one repository module.

**Runner-up:** Node.js 26 LTS + Fastify 5 + `@fastify/type-provider-zod` + `@fastify/swagger` + `better-sqlite3` + Drizzle 0.45 (stable line) [S12, S13, S14]. Everything here is on a stable release line, and `fastify.inject()` is a well-known way to test. The costs are a native addon (`better-sqlite3` 13.2, requires Node >=22) and a type provider that is younger: 1.0.4, published 2026-12-01 [S13, S14]. Choose this if the Drizzle RC or `node:sqlite` RC turns out to be unacceptable. Switching only the database layer to `better-sqlite3` + Drizzle 0.45 also works under Hono.

## Comparison

### Runtime

| | Node 26 LTS | Bun 1.4.5 |
|---|---|---|
| Status | v26 "Lithium" has been LTS since 26.13.0 (2026-10-28). v24 and v22 are also LTS. v27 is alpha [S1, S2] | 1.4.5 published 2026-11-19 [S15] |
| SQLite | `node:sqlite`, release candidate, no flag needed [S7] | `bun:sqlite`, synchronous, API modelled on better-sqlite3 [S16] |
| Cross-platform notes | Same bundled SQLite on every OS | Uses Apple's system SQLite on macOS but its own static build on Linux and Windows. WAL files behave differently per OS [S16] |
| Tooling | Vitest 5.1 supports Node `^22.12 \|\| ^24 \|\| >=26` [S17] | Has its own test runner. Fewer agents have seen Bun-specific failure modes |

Verdict: Node LTS. It behaves more predictably for unattended runs, and SQLite is the same on every OS. Hono also runs on Bun, so this choice can be revisited later.

### Framework plus schema-to-OpenAPI

| Option | Version | One schema → validation, types, OpenAPI? | Notes |
|---|---|---|---|
| Hono + `@hono/zod-openapi` | hono 4.13.23. zod-openapi 1.6.4 (2026-12-04), peer `zod ^4.0.0`, built on `@asteasolutions/zod-to-openapi` 9 [S3, S5] | Yes. The route definition is the contract. `doc31` and `getOpenAPI31Document` output 3.1 [S4] | Official Hono middleware. Web-standard `Request`/`Response`. Hono 5 is at rc.1, so watch for a major upgrade [S3] |
| Hono + `hono-openapi` | 1.6.0, uses Standard Schema (Zod, Valibot, ArkType, TypeBox) [S18, S19] | Yes, through `describeRoute` + `validator` + `openAPIRouteHandler` [S18] | More flexible, but response schemas are declared separately with `resolver()`, and it is a third-party package |
| Fastify 5 + type provider | fastify 5.12.8. `@fastify/type-provider-zod` 1.0.4 (peer zod >=4.2). `@fastify/type-provider-typebox` 6.3 [S12, S13] | Yes, through `@fastify/swagger` transforms | Mature. Official type providers follow the `@fastify/type-provider-*` naming [S20]. Uses a plugin and decorator model, so there are more concepts for agents to learn |
| Fastify + TypeBox | `typebox` 1.4.8 [S12] | Yes. The schema is plain JSON Schema, which Fastify validates natively | Good performance, but TypeBox syntax is less familiar than Zod's and React form code would need a second library |
| Express 5 | 5.3.0 [S12] | No built-in schema layer. You would have to add a third-party library such as zod-to-openapi | Not recommended |
| tRPC + `trpc-to-openapi` | @trpc/server 11.36.5. trpc-to-openapi 3.5.0 (third-party, peer zod 3.25 or 4) [S12] | Partly. The API is RPC-first and REST/OpenAPI is an adapter | Bad fit for an OpenAPI-first REST API that an MCP server and outside tools will call |

### Schema library

Zod 4 is the current line (4.6.7) [S12]. Every recommended package now requires Zod 4 [S3, S13, S5]. Zod also works in the React UI and in MCP tool input schemas, so one library covers all three surfaces.

### SQLite driver

| Driver | Status | Platform/install |
|---|---|---|
| `node:sqlite` | Release candidate in Node 26 LTS. Stable only in v27.0.0-alpha.0.2.0. Added in 22.5, no flag needed since 22.13/23.4 [S7, S8] | Built in, nothing to compile. Note: the v28 nightly docs show the class as `Database`, while Drizzle's examples use `DatabaseSync` [S8, S9]. Keep the import in one file |
| `better-sqlite3` | 13.2.0 (2026-11-14), engines node >=22 [S14] | Native addon. Prebuilt binaries usually exist, but a new Node major can force a compile, and Windows needs build tools for that |
| `bun:sqlite` | Ships with Bun [S16] | Only works on Bun |
| `@libsql/client` | 0.18.0 (2026-09-02) [S14] | Async API, aimed at Turso and remote databases. Unneeded for one local file |

### Query and migration layer

| Option | Status | Fit |
|---|---|---|
| Drizzle | Stable 0.45.4. 1.0 at rc.6. The `node-sqlite` driver and `drizzle-orm/zod` are documented for the RC [S9, S10, S11] | TypeScript schema → types and Zod schemas. `drizzle-kit generate` writes plain SQL migrations to commit. The RC adds SQLite migration conflict detection and machine-readable output from drizzle-kit [S11] |
| Kysely | 0.29.9, Node >=22 [S14] | Excellent type-safe query builder, but table types are written by hand or generated, and it does not produce Zod schemas. Has a migrator but no migration diffing |
| Raw SQL | No dependencies | Types and validation would be written by hand alongside the SQL, which breaks the single-source rule |

## Sources

- [S1] Node.js releases: https://nodejs.org/about/releases/
- [S2] Node.js dist index (26.13.0 is the first release tagged "Lithium" LTS): https://nodejs.org/dist/index.json
- [S3] npm registry: @hono/zod-openapi, hono, @hono/node-server: https://registry.npmjs.org/@hono/zod-openapi , https://registry.npmjs.org/hono
- [S4] @hono/zod-openapi README (doc31, getOpenAPI31Document, app.request examples): https://jsr.io/@hono/zod-openapi/1.6.1/README.md
- [S5] npm registry: @asteasolutions/zod-to-openapi: https://registry.npmjs.org/@asteasolutions/zod-to-openapi
- [S6] Hono testing guide: https://hono.dev/docs/guides/testing
- [S7] Node.js 26 `node:sqlite` docs (Stability 1.2 RC): https://r2.nodejs.org/docs/latest/api/sqlite.html
- [S8] Node.js nightly `sqlite.md` (stable in v27.0.0-alpha.0.2.0, RC in v25.7.0/v24.15.0): https://nodejs.org/download/nightly/v28.0.0-nightly2026112902cca56648/docs/api/sqlite.md
- [S9] Drizzle + Node SQLite: https://orm.drizzle.team/docs/connect-node-sqlite
- [S10] Drizzle Zod (`drizzle-orm/zod`): https://orm.drizzle.team/docs/zod
- [S11] Drizzle releases: https://github.com/drizzle-team/drizzle-orm/releases
- [S12] npm registry: fastify, zod, typebox, express, @trpc/server, trpc-to-openapi, @fastify/type-provider-typebox: https://registry.npmjs.org/fastify , https://registry.npmjs.org/zod , https://registry.npmjs.org/typebox , https://registry.npmjs.org/express , https://registry.npmjs.org/@trpc/server , https://registry.npmjs.org/trpc-to-openapi
- [S13] npm registry: @fastify/type-provider-zod: https://registry.npmjs.org/@fastify/type-provider-zod
- [S14] npm registry: better-sqlite3, @libsql/client, kysely, drizzle-orm: https://registry.npmjs.org/better-sqlite3 , https://registry.npmjs.org/@libsql/client , https://registry.npmjs.org/kysely , https://registry.npmjs.org/drizzle-orm
- [S15] npm registry: bun: https://registry.npmjs.org/bun
- [S16] Bun SQLite docs: https://bun.com/docs/api/sqlite
- [S17] npm registry: vitest: https://registry.npmjs.org/vitest
- [S18] Hono OpenAPI example (hono-openapi): https://hono.dev/examples/hono-openapi
- [S19] hono-openapi repo: https://github.com/rhinobase/hono-openapi
- [S20] Fastify Type Providers: https://fastify.dev/docs/latest/Reference/Type-Providers/
