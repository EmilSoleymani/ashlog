<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/ashlog-banner-dark.png">
    <img src="assets/ashlog-banner-light.png" alt="ashlog: self-hosted issue tracker with epics, Kanban boards, dependencies and an MCP server so AI agents can manage your backlog" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/EmilSoleymani/ashlog/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://github.com/EmilSoleymani/ashlog/actions/workflows/ci.yml/badge.svg?branch=main&event=push" alt="CI on main"></a>
</p>

## Status

Pre-release: Ashlog v1 is being built in the open. The plan is in [docs/v1-plan.md](docs/v1-plan.md).

### v1 progress

<a href="https://github.com/EmilSoleymani/ashlog/issues/1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/EmilSoleymani/ashlog/readme-progress/progress-dark.svg">
    <img src="https://raw.githubusercontent.com/EmilSoleymani/ashlog/readme-progress/progress-light.svg" alt="Progress of each v1 phase: closed tickets out of all tickets in its epic, or the estimated dates for phases whose tickets are not written yet" width="100%">
  </picture>
</a>

Each bar counts the closed sub-issues of that phase's epic on the [v1 map](https://github.com/EmilSoleymani/ashlog/issues/1). Phases whose tickets are not written yet show estimated start and end dates, based on the pace so far. A GitHub Action redraws the bars when issues open or close, and hourly.

## Development

Needs Node.js 26 (24.15 or later works) and pnpm (`npm install --global pnpm`). [CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

```sh
pnpm install
pnpm check   # Biome, typecheck, Vitest
pnpm start   # http://127.0.0.1:3000/health
```
