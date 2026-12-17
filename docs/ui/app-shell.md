# App shell and navigation

Decided on [#13](https://github.com/EmilSoleymani/ashlog/issues/13) (2026-12-06) from a throwaway prototype with three variants. The prototype is kept in commit [1246ef0](https://github.com/EmilSoleymani/ashlog/tree/1246ef0/prototypes/13-app-shell) (folder `prototypes/13-app-shell`, run with `pnpm install && pnpm dev`) and as a [claude.ai artifact](https://claude.ai/artifact/K8eQwGEDKiLA1qyVGzwUGX); it is not part of main.

## Decisions

1. **Left sidebar (prototype variant A).** Top to bottom: the board switcher (current board's badge and name, a menu of boards with `1`-`9` hints and "New board"), a **New issue** button, a search button that opens the command palette, the current board's views (**List**, **Board**, **Epics**) with each epic listed by name under Epics for one-click access to its epic page, then an **All boards** section, and at the bottom the person, `?` help, the theme toggle and the collapse control. The main area has a breadcrumb header (board or "All boards", then the page).
2. **The sidebar collapses into a board rail** (the look of prototype variant C). The « button or `[` toggles it. Collapsed, it is a narrow rail with one badge per board, New issue, search, icons for List / Board / Epics, and icons for the All boards pages (questions with their open count). The choice is remembered per browser, so there is no settings-page toggle.
3. **Questions, Roster and PRs in flight are cross-board pages** under "All boards", not per board. Questions shows the open count as a badge; Roster shows how many agents are working.
4. **One global New issue** (sidebar button or `C`) opens a create dialog with a board picker that defaults to the current board, a ticket type and a title; new issues start in Backlog at Needs triage. The core decides that placement (#169): the dialog sends no column, and any create without one lands in the board's first Backlog column, or its first Todo column when it has none. It works from any page, including the cross-board ones. The list's quick-create row (#14) stays as the in-list path. This supersedes the "no separate New issue form on `C`" line in `docs/ui/issue-list.md`.
5. **Command palette on `⌘K` / `Ctrl K`**: actions (new issue, theme), pages, boards and issues by key or title.
6. **Keyboard shortcuts**, ignored while typing in a field: `C` new issue, `S` board switcher, `1`-`9` jump to board N, `G` then `L` / `B` / `E` for List / Board / Epics, `G` then `Q` / `R` / `P` for Questions / Roster / PRs in flight, `[` collapse sidebar, `T` toggle theme, `?` shortcut help, `Esc` closes any dialog. `j` / `k` in the issue modal come from #14.
7. **Light and dark themes both ship in v1.** The theme follows the OS by default and `T` (or the sidebar toggle) flips it.

## Not adopted

- **Top bar only (variant B):** board as a breadcrumb menu, views as tabs, agents and a question bell in the header. Rejected because it doesn't feel Atlassian-native and would confuse developers used to that ecosystem.
- **Board rail as the only shell (variant C)** with a segmented view control and a floating create button. Kept only as the collapsed form of the sidebar.
