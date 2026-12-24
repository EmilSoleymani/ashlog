# Contributing to Ashlog

Thanks for your interest. This page covers how work gets picked up, how to set up the repo, and what a pull request needs.

## Open an issue first

Most of Ashlog is built by the owner's **build tasks**: scheduled agents that take GitHub issues labelled `ready-for-agent`, build them and open pull requests. An issue with that label may be picked up within hours, so please do not start on one.

If you want to change something, [open an issue](https://github.com/EmilSoleymani/ashlog/issues) that says what you want and why, and wait for a reply before writing code. The owner will tell you whether it fits and whether it is yours to build. A typo or a broken link can go straight to a pull request.

Report security problems privately, as [SECURITY.md](SECURITY.md) says, never in an issue.

## Set up

You need Git, Node.js 26 (24.15 or later works) and pnpm. If you do not have pnpm, `npm install --global pnpm` installs it; it then switches to the version this repo pins.

```sh
git clone https://github.com/EmilSoleymani/ashlog.git
cd ashlog
pnpm install
pnpm check
```

To run the app while you work on it:

```sh
pnpm dev
```

Open http://localhost:5173 and sign in with the one-time setup code printed in the terminal. The web UI reloads as you edit; restart the command after a change to the server or the core. The database is `packages/cli/ashlog.db`, which Git ignores.

To run it the way a user does, with the built web UI on http://127.0.0.1:3000:

```sh
pnpm build
pnpm start
```

## Where things live

| Folder | What it holds |
|---|---|
| `packages/core` | Every rule, and the database |
| `packages/server` | The HTTP API and the MCP endpoint |
| `packages/web` | The React web UI |
| `packages/cli` | The `ashlog` command |
| `e2e`, `proof` | Playwright tests and proof specs |

**Rules live in the core.** Routes, MCP tools and the web UI call it and add no rules of their own. If you find yourself checking a claim or a status in a route, move the check to `packages/core`.

Read these before a change that is more than a few lines:

- [CONTEXT.md](CONTEXT.md) is the glossary. Code, UI text and docs use its terms.
- [docs/adr/](docs/adr/) records the decisions and why they were made. If your change goes against one, say so in the issue.
- [docs/v1-plan.md](docs/v1-plan.md) says what is in v1 and in what order.

Node runs the TypeScript sources directly, so relative imports keep their `.ts` extension, and enums, namespaces and parameter properties are not allowed.

## Checks and tests

| Command | What it does |
|---|---|
| `pnpm check` | Biome, the type check and all Vitest tests |
| `pnpm format` | Fixes formatting and lint errors that Biome can fix |
| `pnpm exec vitest run packages/core/src/rank.test.ts` | Runs one test file |
| `pnpm build` | Builds the web UI |
| `pnpm openapi` | Rewrites `openapi.json`; run it after changing the HTTP API |
| `pnpm --filter @ashlog/core db:generate` | Writes a migration after a change to the database schema |
| `pnpm e2e` | Runs the Playwright tests in `e2e/` |
| `pnpm proof proof/app-shell.spec.ts` | Runs one proof spec and saves its screenshots and video in `proof-results/` |

Playwright needs its browser once: `pnpm exec playwright install chromium`.

- A new or changed rule needs a Vitest test through the core. A new route also needs a test in `packages/server`.
- A change to `packages/web` needs a **proof spec**: a Playwright spec in `proof/` that walks through the change and takes screenshots for the reviewer. Copy `proof/app-shell.spec.ts` to start. A check fails without one.
- A new UI flow also needs a test in `e2e/`.

## Pull requests

Keep a pull request to one issue, start its description with `Closes #<issue>`, and say how you tested it. `pnpm check`, `pnpm build` and `pnpm e2e` must pass; CI runs the same on Linux, and again on Windows and macOS after the merge. Do not add or upgrade a dependency unless the issue says so.

If users will notice the change, add a line under `Unreleased` in [CHANGELOG.md](CHANGELOG.md), written for them.

Ashlog is [MIT licensed](LICENSE), and so is what you contribute.

## Releasing (owner only)

Versions follow [semver](https://semver.org). Everything before `v1.0.0` is a `0.x` pre-release. [ADR 0012](docs/adr/0012-linux-ci-on-prs-full-matrix-on-main-and-ci-made-ui-proof.md) explains the setup. The release workflow that step 4 relies on is added in [#245](https://github.com/EmilSoleymani/ashlog/issues/245).

1. In a pull request, set the new version in `packages/cli/package.json` and `packages/core/src/version.ts`, and run `pnpm openapi`.
2. In the same pull request, rename `Unreleased` in `CHANGELOG.md` to the version and date, such as `## [0.1.0] - 2027-01-15`. Remove its opening note, add an empty `Unreleased` section above it and update the links at the bottom.
3. Merge it, and wait until CI on `main` is green on every system.
4. Tag the merge commit and push the tag. This publishes the npm package and the Docker image, and drafts the GitHub release from the changelog:

   ```sh
   git switch main && git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

5. Check that `npx ashlog@0.1.0 --version` prints the new version, then publish the drafted GitHub release.

A published version cannot be replaced. If something is wrong with it, fix it and release the next one.
