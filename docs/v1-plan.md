# Ashlog v1 phase plan

Locked in [#18](https://github.com/EmilSoleymani/ashlog/issues/18) on 2026-12-07. This is the plan that build tickets are written from. The decisions behind each phase live in `CONTEXT.md` and `docs/adr/`; this file covers only order, shape and estimates.

## Phases

Each phase is one GitHub epic, a sub-issue of the [map](https://github.com/EmilSoleymani/ashlog/issues/1). Its build tickets are sub-issues of the epic, in the order build tasks should take them (ADR 0013), with native blocked-by edges between them.

| # | Phase | Contents | Agent tickets | Runs | Owner review |
|---|---|---|---|---|---|
| 0 | Skeleton (watched session) | pnpm workspace, `/health`, Biome, Vitest, PR CI, Stop hook, `.claude/settings.json` deny rules, cloud environment and setup script, `docs/agents/build-loop.md`, main ruleset, labels, task log issues, Discord Action, the Sonnet and Opus build tasks | none (1 session) | none | 2-3 h live |
| 1 | Core model | Boards, columns and status categories, issues with keys, types, labels, rank and archive, hierarchy and ancestor cycles, blocked-by and computed Blocked, comments, activity, readiness, epic notes with the 250-word Update cap, basic search, OpenAPI | ~14 | 18-22 | 3-5 h |
| 2 | Agent workflow | Person and agent tokens, agents, runs and heartbeats, stale and dead sweeps, claim next and claim issue, hand back and send-backs, questions, answers and the question queue, model tiers, roster, notification channels with encrypted secrets | ~13 | 17-21 | 3-5 h |
| 3 | MCP | HTTP `/mcp` on the shared core, workflow tools filtered per token, stdio shim | ~5 | 6-8 | 1-2 h |
| 4 | Web UI | App shell, issue list and filters, issue view, board with epic rows and drag-and-drop, epic page, question queue, roster, settings (tokens, channels), SSE live updates | ~22 | 33-40 | 9-14 h, plus 5-10 h of fixes |
| 5 | GitHub | GitHub connections (App manifest flow, PATs), polling and optional webhooks, watched repos and issue repos, linked pull requests, done on merge, needs rework, PRs in flight, CI reporting, the "GitHub connection failing" and "CI failure reported" channel events, write-back last | 17 | 22-26 | 5-7 h |
| 6 | Release prep | Data folder and CLI help, npm package, Docker image and compose, backup command, scripted 3-agent demo, README, API and MCP docs, CONTRIBUTING, SECURITY, CHANGELOG; plus the human tickets below | 8 | 10-12 | 2-3 h |
| 7 | Migration (last) | `ashlog import`, import plan and preview, HTTP-only apply endpoint in parts, import report and archive undo, GitHub Issues and Jira skills | ~9 | 12-15 | 3-4 h |

Totals: about **89 agent tickets, 120-145 runs, 36-56 h of owner review**, plus 8-15 h of human tickets.

### Ordering

- Phases run in number order, with one overlap: **phase 4 starts as soon as phase 1's issue API merges** and runs alongside phases 2 and 3, so a build task usually has more than one unblocked ticket.
- GitHub (5) comes after the web shell, because PRs in flight and linked PRs need it.
- Migration (7) is built last (ADR 0014).
- GitHub write-back ("v1 if time", ADR 0007) is the last ticket of phase 5 and **does not block the release**.
- Auto-merge (ADR 0017, 0018) and every other stretch goal on the map stay off v1.

### Human tickets (phase 6, `ready-for-human`, block the tag)

1. Package checks on main CI and the release workflow, in a watched session, because it edits workflows.
2. Security pass over tokens, secrets, the MCP surface and network binding.
3. Publish a first `0.x` pre-release: the clean install test needs a real `npx ashlog`, and it rehearses the v1.0.0 release.
4. Clean install test with `npx ashlog` and Docker on Windows and macOS.
5. Record the 3-agent demo (claiming, opening PRs, asking a question).
6. Tag `v1.0.0` and publish to npm and ghcr, once phase 7 is done too.

## Ticket rules

Phases 1-3 were written on 2026-12-08: epics [#50](https://github.com/EmilSoleymani/ashlog/issues/50), [#51](https://github.com/EmilSoleymani/ashlog/issues/51) and [#52](https://github.com/EmilSoleymani/ashlog/issues/52) (34 tickets), all blocked behind the skeleton issue [#49](https://github.com/EmilSoleymani/ashlog/issues/49). Every ticket carries an explicit model label.

Phase 5 was written on 2026-12-18: epic [#195](https://github.com/EmilSoleymani/ashlog/issues/195) (17 tickets, #196-#212). The poller and CI reporting were split to stay under the size cap, and needs rework became its own Opus ticket.

Phase 6 was written on 2026-12-24: epic [#236](https://github.com/EmilSoleymani/ashlog/issues/236) (8 agent tickets, #237-#244, and 6 human tickets, #245-#250). When the phase 7 tickets are written, its epic becomes a blocker of [#250](https://github.com/EmilSoleymani/ashlog/issues/250).

- **Written phase by phase.** Phases 1-3 are written right after #18 closes (with `/to-tickets`); each later phase once the one before it is about half merged, so tickets can name real files and functions.
- **Shape (ADR 0013):** what to build, checkable done criteria, the areas it touches (`core`, `server`, `web`), a model label, native blocked-by edges, and "needs a proof spec" on UI tickets. About 400 changed lines at most; bigger work is split.
- **Tests:** every core rule gets Vitest tests through the core. Every UI ticket adds or updates its proof spec and one Playwright e2e test for its main flow.
- **Model labels:** everything is Sonnet except these eight, labelled `model:opus`:
  1. Claim next: atomic claim, pickable rules, and the order (rework, then tier, then rank) (phase 2)
  2. Person and agent tokens: hashing, expiry and auth on every route (phase 2)
  3. Held-issue limit on every agent write, split from tokens because it needs claims first (phase 2)
  4. GitHub connections: App manifest flow and encrypted secrets (phase 5)
  5. Pull request poller and links by issue key (phase 5)
  6. Needs rework and rework first in claim next (phase 5)
  7. Board drag-and-drop with epic rows (phase 4)
  8. Import apply in resumable all-or-nothing parts (phase 7)

## Build tasks

Updates ADR 0013, which planned an Opus task only after Sonnet proved itself:

- **Sonnet:** every 2 hours, around the clock, as ADR 0013 decided.
- **Opus:** set up in the skeleton session, **once nightly**. The owner runs it by hand when several Opus tickets are unblocked at once (most likely Dec 13-20: tokens, then claim next, then the held-issue limit). It can be switched off once the import apply ticket merges.
- At most 2 Opus tickets are unblocked at the same time.

## Open-source hygiene (phase 6)

A short CONTRIBUTING, semver with `0.x` pre-releases until `v1.0.0`, and a hand-written CHANGELOG at release. Where Ashlog runs day to day is decided after v1.

## Estimates and calendar

The estimates assume **10 h of owner review a week through December 2026, then 4 h a week from January 2027** (during the test game). They are for planning only; they do not change how tickets are written or ordered.

Runs are not the bottleneck: up to 12 Sonnet runs a day far outpace reviews. A ticket unblocks only once its blocker's PR merges, so runs with nothing unblocked exit silently. The calendar follows the owner's merges.

| When | Expected state | Opus tickets unblocked |
|---|---|---|
| Dec 9-12 | Skeleton session done, build tasks on | |
| ~Dec 24 | Phases 1-3 merged (about 30 PRs a week) | Tokens ~Dec 13-15, claim next ~Dec 16-18 |
| Dec 31 | About half of phase 4 merged | Board drag-and-drop ~Dec 26 to Jan 5 |
| Jan to late Feb 2027 | Rest of phase 4, then 5, 6 and 7 (about 10-12 PRs a week, plus 1-2 weeks of UI fixes) | GitHub connections mid to late Jan, poller late Jan to early Feb, needs rework early Feb, import apply late Feb |
| ~End of Feb 2027 | All agent tickets merged | |
| ~Late March 2027 | Human tickets done, **`v1.0.0` tagged** (2-4 weeks at 4 h a week) | |
