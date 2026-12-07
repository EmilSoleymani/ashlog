# Epic page

Decided on #16 (2026-12-07) from a throwaway prototype. The prototype is kept on branch `prototype/16-epic-page` (commit `0d3bb3a`, `prototypes/epic-page`, run `pnpm install && pnpm dev` there) and as a [claude.ai artifact](https://claude.ai/artifact/VpDUdGakQwtp97FsmgQWpq).

## Layout: Atlassian-faithful

- Laid out like any issue: breadcrumb (board, epic key), title, Markdown description, and a details sidebar (status, readiness, model tier, labels, repos, created by).
- Under the description: the **epic progress** bar, then one tab bar with five views, each with a count: **Tickets**, **Updates**, **Risks**, **Decisions**, **Learnings**. Tickets is the default view.
- The sidebar also shows the latest Update with its health and a link to the Updates view.
- Rejected: tickets always visible beside one feed of all notes with filter chips (B), and a status-report page that leads with the latest Update (C).

## Epic progress

The bar counts only the epic's direct children, like every other count in Ashlog; sub-issues are never counted. It shows "N% done · X of Y issues", is split by status category (Done, In review, In progress, Todo, Backlog) with a legend, and leaves canceled children out with a note saying how many.

## Tickets view

A tree of the epic's children, sub-issues expandable under each. A row shows ticket type, key, title, **Blocked** and **Needs rework** badges, linked PRs, a small sub-issue progress bar (`1/3`), the claim (agent or person) and the status. Above it: Hide closed, Expand all, Collapse all, and **Add child issue**. Clicking a row opens the shared issue view (see `docs/ui/issue-list.md`).

## Epic notes

Each of the four note views lists its notes newest first, with **Add …** at the top opening an inline form. Every note shows its author (a person, or an agent with its harness and a session link), its date and any related issues.

- **Decision**: title, what was decided, why, alternatives rejected (optional), state Proposed, Decided or Superseded.
- **Risk**: title, what could go wrong, likelihood and impact (Low, Medium or High), mitigation, state Open, Mitigated, Accepted or Closed.
- **Learning**: title and Markdown text.
- **Update**: a health (On track, At risk, Off track; required) and a Markdown body.

## Update editor

A live word meter sits under the text: green, then amber past 85% of 250 words, then red with "N over" past 250. **Post update** stays disabled until a health is picked and the body has 1 to 250 words. Issue keys typed in the body (`ASH-14`) become its related issues.

## Not carried forward

The likelihood × impact matrix on the Risks view. Dropped to keep the page simple; it can come back later.
