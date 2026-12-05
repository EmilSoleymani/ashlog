# How should a self-hoster install and run Ashlog?

Researched 2026-12-05. Every claim links to a source listed at the end.

## Answer

**Ship one npm package with no native dependencies (`npx ashlog`) as the main way to install, plus an official Docker image for home servers. Add prebuilt single binaries later. Don't build a desktop wrapper.**

1. **Use `node:sqlite` rather than better-sqlite3.** `node:sqlite` became a release candidate in Node v25.7.0 and v24.15.0. It is marked Stable in the v27/v28 docs [1]. Node 26 is the current Active LTS [2]. Requiring Node >= 24.15 makes Ashlog pure JavaScript, so `npx` never needs a compiler. If the `node:sqlite` API changes before Stable reaches LTS, keep a thin DB adapter so better-sqlite3 or `bun:sqlite` can be swapped in.
2. **`npx ashlog` (or `npm i -g ashlog` then `ashlog`) runs a single process.** It serves the HTTP API, the built React SPA and the MCP Streamable HTTP endpoint at `/mcp`, bound to `127.0.0.1` by default. The MCP spec says local servers SHOULD bind to localhost and MUST validate `Origin` [3]. A separate `ashlog mcp` subcommand provides stdio for clients that launch MCP servers as subprocesses [4]. Backlog.md uses the same pattern (`backlog mcp start` next to `backlog browser`) [5].
3. **Data lives in OS-standard paths**, overridable with `ASHLOG_DATA_DIR` or `--data`:
   - Linux: `$XDG_DATA_HOME/ashlog` (default `~/.local/share/ashlog`); config in `$XDG_CONFIG_HOME/ashlog`
   - macOS: `~/Library/Application Support/ashlog`
   - Windows: `%LOCALAPPDATA%\ashlog`

   These follow env-paths [6], minus its default `-nodejs` suffix. In Docker, data goes in a `/data` volume.
4. **Migrations run automatically at startup**, after a copy of the `.db` file is saved next to it. Vikunja works this way: replace the binary, restart, and migrations run [7]. Upgrading is `npx ashlog@latest`, `npm update -g ashlog`, or `docker compose pull && up -d`. Actual Budget documents `npm update -g` the same way [8].
5. **Docker image:** `docker run -p 3000:3000 -v ashlog:/data ghcr.io/.../ashlog`, plus a short `compose.yaml`. This is the default for Linux home servers and NAS boxes, as with Kanboard [9], Memos [10], Vikunja [7] and Actual [11].
6. **Later, single binaries via `bun build --compile`**, published as npm `optionalDependencies` per platform, as Backlog.md does [5][12]. Bun cross-compiles to 8 targets and embeds the SPA [13]. Node SEA is still Stability 1.1 "Active development", and its asset VFS is 1.0 "Early development" [14]. Revisit SEA in 2027.

## Comparison

| Criterion | npm / npx | Single executable (Bun / Node SEA) | Docker + compose | Desktop (Tauri / Electron) |
|---|---|---|---|---|
| One command on macOS, Windows, Linux | Yes, if Node >= 24 is installed | Yes (download and run); macOS needs codesign [13][14] | Linux yes; Mac and Windows need Docker installed | Yes (installer), but poor fit for a headless server |
| UI served by the same process | Yes (static SPA from the package) | Yes. Bun embeds HTML imports [13]; SEA uses assets/VFS [14] | Yes | The UI is the webview, and a server still runs as a sidecar [15] |
| Location of SQLite file and config | XDG / AppData via env-paths-style lookup [6] | Same | Volume (`/data`) | App data dir |
| Upgrades | `npm update -g` / `npx ashlog@latest` [8] | Replace the binary and restart [7]; or npm optionalDeps [12] | `compose pull` | Auto-updater, plus signing for each OS |
| Migrations | Automatic at startup | Same | Same, run on container start | Same |
| MCP alongside | `/mcp` in the same process; `ashlog mcp` stdio subcommand | Same binary, `mcp` subcommand | HTTP `/mcp` only. stdio would need `docker exec -i` | Sidecar; awkward for stdio clients |
| Native-module pain | None with `node:sqlite` [1]. better-sqlite3 now uses N-API prebuilds but falls back to compiling where none exist [16] | `bun:sqlite` is built in [13]. SEA needs `.node` addons extracted to temp and loaded with `dlopen` [14] | None (built per arch in CI) | Tauri's guide uses pkg for the Node sidecar [15]; Electron needs ABI-matched rebuilds [16] |
| Maintenance cost | Lowest | Medium (8 targets, signing) | Low | Highest |

**Notes**
- **npm:** Actual's sync server is an npm global (`actual-server`) that needs Node >= 22 [8] and depends on better-sqlite3 [17]. That native dependency is the pain Ashlog avoids by using `node:sqlite`. Backlog.md's `cli.js` launcher pulls a platform binary through `optionalDependencies` [12], so npm users get a compiled binary and never touch native modules.
- **Node SEA:** `node --build-sea config.json` has existed since v25.5.0. It supports ESM with `mainFormat: "module"`. CI tests macOS on arm64 only, and Alpine is excluded [14]. It is usable but still moving.
- **Bun compile:** Linux, Windows and macOS on x64 and arm64, plus musl variants. It embeds the frontend, and `bun:sqlite` resolves the DB relative to the working directory, so Ashlog must pass an absolute data path [13]. The cost is that the server must also run on Bun, so the Node and Bun runtimes must stay compatible behind a DB adapter.
- **Docker:** This is the de facto standard, even for single-binary Go apps. Plane goes further: compose-only, with Postgres, Redis and MinIO, and needs 4 GB of RAM at minimum [18]. Ashlog should not need that weight. One container plus one volume is enough.
- **Desktop:** Actual ships Electron apps [11], but Actual is a local-first finance tool. An issue tracker shared with Claude and other machines belongs on a server. Tauri would still need a compiled Node sidecar [15], so it adds a layer on top of option 3 without removing anything.

## What comparable tools do

| Tool | Stack | Install paths | DB / migrations |
|---|---|---|---|
| Vikunja | Go | Single binary with the frontend bundled, Docker, distro packages [7] | SQLite bundled; migrations run automatically on restart [7] |
| Kanboard | PHP | Docker image; `/var/www/app/data` volume holds SQLite [9] | SQLite by default, `DATABASE_URL` for others [9] |
| Plane | Python/TS | Docker Compose / install script; 4 GB RAM minimum [18] | Postgres, Redis, MinIO [18] |
| Backlog.md | TS on Bun | `npm i -g`, `bun add -g`, brew, nix; per-platform compiled binaries [5][12] | Markdown files; `backlog mcp start` (stdio) [5] |
| Actual Budget | TS / Node | npm global `actual-server`, Docker, Electron desktop, PikaPods [8][11] | better-sqlite3 [17]; `ACTUAL_DATA_DIR` [8] |
| Memos | Go | Docker, compose, binary (Linux, macOS, Windows), Kubernetes [10][19] | SQLite by default, `--data` dir [19] |

Pattern: every tool offers Docker. Go tools add a single binary. TypeScript tools use npm, and the newest one (Backlog.md) ships compiled binaries through npm.

## Sources

1. node:sqlite docs (stability history): https://nodejs.org/download/nightly/v28.0.0-nightly2026112902cca56648/docs/api/sqlite.md
2. Node.js releases: https://nodejs.org/en/about/releases/
3. MCP Streamable HTTP (2026-07-28): https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md
4. MCP transports overview (2026-07-28): https://modelcontextprotocol.io/specification/2026-07-28/basic/transports.md
5. Backlog.md README: https://github.com/MrLesk/Backlog.md
6. env-paths: https://github.com/sindresorhus/env-paths
7. Vikunja installing: https://vikunja.io/docs/installing/
8. Actual server CLI: https://actualbudget.org/docs/install/cli-tool
9. Kanboard Docker: https://docs.kanboard.org/v1/admin/docker
10. Memos install: https://usememos.com/docs/install
11. Actual install overview: https://actualbudget.org/docs/install
12. backlog.md npm metadata: https://registry.npmjs.org/backlog.md/latest
13. Bun single-file executables: https://bun.com/docs/compiler/executables
14. Node SEA docs (v26.12.0): https://nodejs.org/download/release/latest/docs/api/single-executable-applications.html
15. Tauri Node.js sidecar: https://v2.tauri.app/learn/sidecar-nodejs/
16. better-sqlite3 releases: https://www.github.com/WiseLibs/better-sqlite3/releases
17. @actual-app/sync-server npm metadata: https://registry.npmjs.org/@actual-app/sync-server/latest
18. Plane Docker Compose: https://developers.plane.so/self-hosting/methods/docker-compose
19. Memos binary deploy: https://usememos.com/docs/deploy/binary
