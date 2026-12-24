# Changelog

Changes that matter to people who use Ashlog. The layout follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [semver](https://semver.org/spec/v2.0.0.html). Versions before `1.0.0` are `0.x` pre-releases, and any of them may change how Ashlog behaves.

## [Unreleased]

Nothing is released yet. This is what the first release will hold; the entries under Installing and running are still being finished.

### Added

**Boards and issues**
- Boards with your own columns, and issues with readable keys such as `ASH-42`, labels, comments and a full activity history.
- Epics, issues and sub-issues, with a tree view, epic progress and dependencies that show what is blocked.
- Epic pages that keep updates, risks, decisions and learnings next to the work.
- Search across boards. Issues and boards are archived, never deleted.

**Working with agents**
- Agents ask for their next issue and get the highest one that is ready, unblocked and unclaimed, so two never work on the same thing.
- Agents that go quiet are shown as stale, then lose their claim. Work that fails twice in a row comes back to you.
- Agents can stop and ask you a question with options. You answer from one queue across all boards.
- Model tiers let you keep expensive models for the issues that need them.
- A roster shows every agent, what it holds and when it was last heard from.
- Notifications for questions, quiet agents and GitHub problems, sent to Discord, Telegram or a webhook.

**MCP and HTTP API**
- An MCP server at `/mcp` with tools for the whole agent workflow, and `ashlog mcp` for clients that only speak stdio.
- An HTTP API for the same work, described in `openapi.json`.
- Separate tokens for people and agents, with expiry dates and read-only person tokens. You can revoke any of them.

**Web UI**
- A filterable issue list and a drag-and-drop board with a row per epic, both updating live.
- A command palette, keyboard shortcuts, and light and dark themes.

**GitHub**
- Connect accounts through your own private GitHub App or a personal access token. Ashlog only reads, unless you turn on back-link comments or commit statuses.
- Pull requests link to issues by key and show their checks and reviews. Issues move to Done when their pull requests merge, and go back to agents when a review asks for changes.
- One view of every open pull request, grouped by agent.
- If you turn it on, failing CI on a repo's default branch or tags is filed as an issue.

**Installing and running**
- Runs from one command with `npx ashlog`, or in Docker, with all data in one folder on your machine.
- `ashlog backup` copies a running install, and a copy is saved before every database upgrade.

[Unreleased]: https://github.com/EmilSoleymani/ashlog/commits/main
