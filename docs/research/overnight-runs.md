# Overnight Claude Code runs: how they work and what limits them

Researched 2026-12-05 from code.claude.com docs, the anthropics/claude-code-action docs, and Anthropic engineering posts. Cloud scheduled tasks are a **research preview**, so limits and behavior may change [R1].

## Answer

- **Use a cloud scheduled task (formerly "routine")** with a nightly schedule trigger. Each run is a fresh cloud session that clones the repo, runs in **auto mode**, pushes to a `claude/`-prefixed branch, and can open a PR. It runs while your laptop is closed and counts against your normal subscription usage [R1][R3].
- **Permissions:** you can't choose a mode for the run. It starts in auto mode, where a classifier approves or blocks actions. A run stops and **waits for a human** if an action matches an `ask` rule, or after 3 blocks in a row or 20 in total. So **don't put `ask` rules in the repo's settings**. Use `deny` rules and hooks for hard limits [R1][R4].
- **Limits:** you share usage/rate limits with all your other Claude usage. Scheduled runs are capped at 100/hour per account, and the minimum cron interval is 1 hour. The VM has about 4 vCPU, 16 GB RAM and 30 GB disk. Commands time out at 2 min by default (10 min max), plus up to 30 min more in the background. Setup scripts are only cached if they finish in about 5 min [R1][R2]. **The docs give no overall wall-clock cap on a session.** I couldn't confirm one either way.
- **GitHub gotcha:** in cloud sessions, the GitHub proxy rejects GraphQL, so **`gh pr create` / `gh pr` / `gh issue` fail**. Use the built-in GitHub tools or `gh api` (REST) [R2].
- **CI reaction:** "Auto-fix" (needs the Claude GitHub App) lets a session respond to CI failures and review comments on its PR. It can't detect merge conflicts [R3].
- **Recommendation:** use a cloud scheduled task as the primary engine. Keep claude-code-action as a fallback or as a PR reviewer. Protect `main` with a ruleset the run can't bypass. Make "done" checkable: tests, a `Stop` hook and a progress/checklist file, with one slice per run [R5][R7].

## Detail

### How scheduled tasks work
- A task is a saved prompt, plus repos, an environment and connectors. It can have triggers: **Schedule** (hourly/nightly/weekly/one-off/custom cron), **API** (`/fire` POST with a bearer token), and **GitHub** events [R1].
- The prompt "must be self-contained and explicit about what to do and what success looks like." Fired `text` payloads are wrapped as untrusted data [R1].
- Cron is in UTC unless you use `CRON_TZ=`. A schedule set exactly on the hour may start several minutes late. Expressions that run more often than hourly are rejected [R1].
- Run status "Succeeded" only means the session ended without error, not that the work got done. You have to read the transcript [R1].
- If GitHub is disconnected, runs are skipped for up to 72 h, after which the task turns off [R1].

### Cloud environment
- Each session gets a fresh Ubuntu 24.04 x86_64 VM with common toolchains, and the repo is cloned at the start [R2].
- **Setup script:** runs before Claude starts. The filesystem snapshot is cached for about 7 days if setup finishes in about 5 min. Running services aren't cached [R2].
- **SessionStart hook:** set in the repo's `.claude/settings.json`. It runs on every session, local and cloud. Use it for things like `npm install` [R2].
- Repo `.claude/settings.json` hooks and permission rules load **only in single-repo sessions** [R2]. Keep Ashlog to one repo per task.
- **Network:** None / Limited (default allowlist of package registries, GitHub and cloud SDKs, plus domains you add) / Full. GitHub, connectors and the Anthropic API are reachable at every level [R2].
- **Env vars** can be read by anyone using the environment. Store API keys as **network secrets**: the agent proxy injects them per host, and the key never enters the VM [R2].
- **GitHub proxy** [R2]:
  - Uses scoped credentials.
  - Only serves the repos attached to the session.
  - Rejects tag pushes and branch deletions.
  - **Does not restrict which branch is pushed.** Use GitHub rulesets for that.
  - Blocks GraphQL.

### Permissions in unattended runs
- Cloud sessions offer Accept edits, Plan and Auto. There's no Manual or Bypass [R6].
- Settings-file `defaultMode` values of `bypassPermissions`/`dontAsk` are ignored in cloud [R4].
- Auto mode blocks these by default: `curl | bash`, force push, production deploys, "merging a pull request no human has approved", and mass deletes [R4].
- Auto mode allows pushes to any repo branch, including the default branch [R4]. That makes branch protection essential.
- When auto mode starts, broad allow rules like `Bash(*)` are dropped. Narrow rules like `Bash(npm test)` still apply [R4].
- Repeated-block thresholds (3 consecutive, 20 total) are **not configurable** [R4].
- Always-prompt cases include `ask` rules, `AskUserQuestion` and critical `rm` paths [R4].
- Deny rules hold in every mode [R4][R5].
- If auto mode is unavailable (org disabled it, or the model doesn't support it), the run keeps the mode it launched in [R1].

### Opening PRs and reacting to CI
- The routines docs' example tasks "open a draft pull request" [R1]. In interactive sessions, PRs come from **Create PR** / **Create draft PR** [R6].
- I couldn't find documented API details for how Claude opens a PR on its own in a scheduled run. Expect it to use the built-in GitHub tools or REST `gh api`. **Verify this on the first run.**
- **Auto-fix** [R3]:
  - Requires the Claude GitHub App.
  - Can be turned on per PR, including any PR URL pasted into a session.
  - On a CI failure or review comment, Claude makes clear fixes and pushes them. It asks before acting on ambiguous requests.
  - It doesn't react to merge conflicts.
- A **GitHub trigger** (e.g. `check_run`/PR events) can also start a fresh session. Webhook events are subject to hourly caps, and events beyond the cap are dropped [R1].

### GitHub Actions alternative (claude-code-action)
- Runs in your repo's workflows: interactive `@claude` mode, or automation mode with a `prompt` (including on `schedule` cron) [R8].
- Auth uses `ANTHROPIC_API_KEY`, or `CLAUDE_CODE_OAUTH_TOKEN` (subscription, made with `claude setup-token`), or OIDC [R8].
- In automation mode, Claude has no shell/GitHub tools until you grant them with `--allowedTools` or `settings` [R8].
- Cost controls: `--max-turns`, workflow `timeout-minutes` and concurrency [R8].
- Fails CI if it uses the default `GITHUB_TOKEN`. Pushes made with that token don't trigger workflows [R8].
- GitHub only runs scheduled workflows from the default branch, and disables them after 60 days of inactivity in public repos [R8].

| | Cloud scheduled task | claude-code-action |
|---|---|---|
| Permissions | Auto mode (classifier), can stall on prompts | Exact allowlist, no human prompts |
| Hard caps | Usage limits only; no documented turn cap | `--max-turns`, job timeout |
| Compute | Anthropic VM, no Actions minutes | GitHub runner minutes (6 h job max per GitHub, not verified here) |
| Inspect/steer | Full session transcript, can continue it | Logs and PR comments only |
| CI loop | Auto-fix built in | Re-trigger via `@claude` or workflow events |
| Maturity | Research preview | v1 GA action |

### What the docs recommend for long unattended work
- **Five questions before going unattended** [R5]:
  - What does done look like?
  - How does it check its own work?
  - What may it touch?
  - What stops it?
  - Who signs off?
- Also: "protect `main` with a GitHub branch rule the task can't bypass" and "watch the first few runs" [R5].
- **CLAUDE.md:** keep it short. Include the exact test/typecheck/lint commands and any gotchas. Rules that "can't have exceptions" go in hooks or deny rules, not CLAUDE.md [R5].
- **Stop hook:** exit 2 blocks the turn from ending until checks pass. The cap is 8 consecutive blocks, adjustable with `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`. Also `/goal` for long background runs, and ask for *evidence* (commands run plus their output) [R5].
- **Long-running harness pattern** [R7]:
  - A JSON feature list where agents only flip `passes`.
  - A progress file plus git history.
  - **One feature per session.**
  - A startup routine: read progress, run init, smoke-test before starting new work.
  - End-to-end tests, not just unit tests.

## Constraints and recommendations for Ashlog

1. **Engine:** a nightly cloud scheduled task (e.g. `7 2 * * *` UTC) on a single repo, with a dedicated environment set to Limited network and package managers allowed.
2. **Branch safety:** add a GitHub ruleset on `main` that requires a PR and passing checks, and that can't be bypassed by the connected identity. Auto mode will otherwise push to `main`.
3. **No `ask` rules** in `.claude/settings.json`, because they stall the run until morning. Use `deny` for secrets and destructive commands, and narrow `allow` rules for test/build commands.
4. **Done = green:** add a `Stop` hook that runs the test suite and exits 2 on failure. Make sure the test suite fits the 10-min max command time (raise it with `BASH_MAX_TIMEOUT_MS` if needed).
5. **State files:** `docs/slices.json` (the backlog with `passes` flags) and `PROGRESS.md`. The prompt says: read both, pick the next slice, implement it, test it, update both, push, open a PR, and stop.
6. **PRs:** tell the prompt to use the built-in GitHub tools or `gh api`, never `gh pr`. Turn on auto-fix (install the Claude GitHub App) so CI failures get fixed without you.
7. **Setup:** put toolchains in the setup script (under 5 min) and `npm install`-style steps in a SessionStart hook.
8. **Secrets:** use network secrets, not env vars.
9. **Budget:** one slice per night keeps usage predictable. Turning on usage credits allows overage, otherwise runs are rejected at the limit. At the weekly review, read transcripts (not just "Succeeded").

## Unconfirmed
- Maximum wall-clock duration of a cloud or scheduled session (none documented).
- The exact mechanism a scheduled run uses to create a PR without the UI button.
- The exact GitHub-webhook hourly cap numbers.
- The 6 h GitHub Actions job limit (GitHub's docs, not fetched).

## Sources
- [R1] https://code.claude.com/docs/en/routines.md
- [R2] https://code.claude.com/docs/en/cloud-environments.md
- [R3] https://code.claude.com/docs/en/claude-code-on-the-web.md
- [R4] https://code.claude.com/docs/en/permission-modes.md
- [R5] https://code.claude.com/docs/en/best-practices.md
- [R6] https://code.claude.com/docs/en/web-quickstart.md
- [R7] https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- [R8] https://code.claude.com/docs/en/github-actions.md (and https://github.com/anthropics/claude-code-action)
