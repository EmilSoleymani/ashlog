# Issue list, filters and editing

Decided in [#14](https://github.com/EmilSoleymani/ashlog/issues/14) (2026-12-06) after a throwaway prototype with three variants. The prototype code is kept in commit [e016605](https://github.com/EmilSoleymani/ashlog/tree/e016605/prototypes/issue-list-14) (folder `prototypes/issue-list-14`, run with `pnpm install && pnpm dev`); it is not part of main.

## Decisions

1. **List layout (prototype variant A).** A search box and filter chips (Type, Status, Epic, multi-select) sit above the list. The list is grouped by epic, with a "No epic" group last, and rows are ordered by rank inside each group. A sub-issue row shows its parent's key before its title. Each row shows ticket type, issue key, title, a Blocked tag (computed), the claim (agent or person) and the status.
2. **Quick create.** A create row at the top of the list: pick a ticket type, type a title, press Enter. It takes the epic and status from the active filters when exactly one is selected, and the new issue opens in the side panel. The side panel also has an "Add sub-issue" row.
3. **Editing happens in a side panel by default.** Clicking a row opens a right-hand panel while the list stays visible. It holds the title, type, status, readiness, parent, claim, blocked by (with "Blocks" listed under it), children and description.
4. **The same issue also opens as a centered modal** (prototype variant B, close to Atlassian's issue modal): breadcrumb of ancestors with a Change parent button at the top, main column with description, children, Links (blocked by and blocks) and activity, and a side column with the fields. `j` / `k` step through the list and `Esc` closes. The panel has a control to open the issue in the modal, and the board view opens issues in this same modal, as Atlassian does. Build one issue view used in both containers, not two.
5. **Setting parent and adding a blocker.** Both use a searchable issue picker. Any issue may be picked; when the server rejects it (ADR 0002), the error is shown next to the field and names the offending path, such as `Cycle: ASH-4 blocked by ASH-8 blocked by ASH-4`. Epics show "always top level" instead of a parent field.
6. **Descriptions render as Markdown, like Jira.** The description shows rendered Markdown and switches to an editor on click. The prototype only had a plain textarea; this applies to the real UI in both the panel and the modal.

## Not adopted

- A facet sidebar with counts and a typed query bar (`type:bug epic:ASH-2`) for filters.
- Inline outliner editing (Enter for a sibling, Tab / Shift+Tab to set the parent).
- A separate "New issue" form modal on the `C` key. Quick create is the v1 path; a later ticket can add the form modal if it's missed.
