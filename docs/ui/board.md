# Board view

Decided on #15 (2026-12-07) from a throwaway prototype. The prototype is kept in commit `eb40b92` (`prototypes/15-board-epic-rows/index.html`, open it in a browser) and as a [claude.ai artifact](https://claude.ai/artifact/QHBXx7AyEwzgGh5jEcNxef).

## Layout: epic swimlanes

- Status columns across the top, one per board column, with a count of the cards in each.
- One row per epic, ordered by epic rank, with a **No epic** row at the bottom. Rows come from `parent_id`, not from a separate entity.
- Each row header shows the epic's title and key, done/total, a progress bar, how many open issues in it are blocked, and the latest Update health.
- Rows collapse; a collapsed row shows only per-column counts. Collapse state is per viewer.
- Rejected: flat columns with an epic chip on each card (B), and an epic list in a side rail with a focus mode (C).

## Cards

A card shows the issue key and ticket type, title, sub-issue progress (`1/3 sub`), linked PR count, and badges: **Blocked · ASH-x** (naming the open blockers), **Needs rework**, open questions, readiness and model tier. A claimed card shows who holds it: the agent name, its harness and how long, with a stale marker, or the person's name. Sub-issues are not cards of their own on the board; they show as a count and are listed in the issue view.

## Blocked

**Blocked** stays computed and is shown as a badge on the card (like GitHub), not a column, a flag or a separate section. This confirms the provisional call from #9. Cards unblock as soon as their last blocker closes.

## Issue view

Clicking a card opens the issue in an Atlassian-style modal over the board: description rendered as Markdown (like Jira), a details panel (status, epic, readiness, claim, blocked by, model tier, linked PRs), sub-issues, questions and comments. It is the same issue view the issue list opens (see `docs/ui/issue-list.md` on #14). Status and epic can be changed from it.

## Drag and drop

- Dragging within a cell sets rank between the neighbours; dragging to another column changes status.
- Dragging a card into another epic's row **changes its parent** to that epic (or removes it, in No epic), with an Undo toast. Its sub-issues move with it.
- A card an agent has claimed **can** be dragged by a person; a warning names the agent and says the claim is kept.
- Every drag has a non-drag path: the card's ⋯ **Move to…** menu (column, epic, top or bottom of cell), and keyboard dragging through `@dnd-kit/react` (ADR 0011).
- Each drop sends one patch (status, parent, rank); the server enforces the hierarchy rules (ADR 0002).
