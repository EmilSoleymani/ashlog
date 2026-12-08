<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/ashlog-banner-dark.png">
    <img src="assets/ashlog-banner-light.png" alt="ashlog: self-hosted issue tracker with epics, Kanban boards, dependencies and an MCP server so AI agents can manage your backlog" width="100%">
  </picture>
</p>

## Status

Pre-release: Ashlog v1 is being built in the open. The plan is in [docs/v1-plan.md](docs/v1-plan.md).

## Development

Needs Node.js 26 (24.15 or later works) and pnpm (`corepack enable`).

```sh
pnpm install
pnpm check   # Biome, typecheck, Vitest
pnpm start   # http://127.0.0.1:3000/health
```
