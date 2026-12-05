# Drag and drop for the Ashlog board (status columns x epic swimlanes)

Researched 2026-12-05. Versions and dates come from the npm registry (`registry.npmjs.org/<pkg>`).

## Answer

**Recommendation: `@dnd-kit/react` (0.5.3, released 2026-10-31).** Make each board cell (epic x status) a sortable `group`, give each cell a low-priority `useDroppable` so empty cells accept drops, and use the `move` helper in `onDragOver`. You get keyboard dragging, a screen-reader live region and pointer/touch sensors built in. Because it runs on pointer events, Playwright can drive it with `mouse.down/move/up` or with the keyboard. That suits tests written by unattended agents.
Risk: it is still 0.x, so the API may change between versions. Pin an exact version.

**Runner-up: Atlassian Pragmatic drag and drop (`@atlaskit/pragmatic-drag-and-drop` 4.0.0, 2026-09-24).** It is very well maintained, small, and powers Trello, Jira and Confluence. But there is no keyboard dragging; the docs tell you to build action menus instead. It also sits on native HTML5 drag events, which are less reliable to automate. Pick it only if performance becomes a real problem.

**Not recommended for new work:** `@hello-pangea/dnd` (no release since February 2025) and legacy `@dnd-kit/core`/`sortable` (no release since December 2024).

## Comparison

| | @dnd-kit/react | Pragmatic DnD | @hello-pangea/dnd |
|---|---|---|---|
| Latest / date | 0.5.3 / 2026-10-31 | 4.0.0 / 2026-09-24 | 18.0.1 / 2025-02-09 |
| 2D grid of cells | Yes (groups + droppables) | Yes (any element can be a drop target; you write the reorder logic) | One vertical list per cell works; grid layouts *within* a list not supported |
| Reorder within cell | Yes (`useSortable`) | Yes, via `hitbox` + `reorder` utilities | Yes |
| Keyboard drag | Yes | No (action menus recommended) | Yes |
| Screen reader | Built-in live region | Optional `live-region` package | Built-in announcements |
| Touch | Yes (sensors) | Yes, iOS and Android stated | Yes |
| Playwright | Pointer events or keyboard | Native HTML5 DnD; `dragTo` or careful mouse moves | Mouse or keyboard |

## Detail

### @dnd-kit/react (new line)
- **Architecture.** dnd-kit has been rewritten as layers: `@dnd-kit/abstract` underneath, `@dnd-kit/dom` on top of it, and thin framework adapters (`@dnd-kit/react`, vue, svelte, solid). The README lists "multiple containers", grids and virtualized lists as use cases. Sources: [README](https://raw.githubusercontent.com/clauderic/dnd-kit/main/README.md); [npm](https://www.npmjs.com/package/@dnd-kit/react).
- **Docs.** The site shows this line as "Latest". The `@dnd-kit/core` docs now live under `/legacy/`. Sources: [dndkit.com](https://dndkit.com/); [legacy accessibility](https://dndkit.com/legacy/guides/accessibility/).
- **Multiple containers.** The official multiple-lists guide works like this ([guide](https://dndkit.com/react/guides/multiple-sortable-lists/)):
  - Items call `useSortable({id, index, group, type, accept})`.
  - Each column calls `useDroppable` with `CollisionPriority.Low`, so drops on empty columns work.
  - `onDragOver` calls `setItems(items => move(items, event))`.
  - Columns can themselves be sortable.
  - To support cancel, snapshot your state in `onDragStart` and restore it in `onDragEnd`. dnd-kit reverts only its own optimistic changes.
- **Ashlog mapping.** Use a cell group key `${epicId}:${status}`. On drop, turn the new group back into an `epicId` + `status` patch (my inference from the guide, not tested).
- **Accessibility and input.** The README lists keyboard support, default ARIA attributes, customizable screen-reader instructions and built-in live regions, plus pointer, mouse, touch and keyboard sensors ([README](https://raw.githubusercontent.com/clauderic/dnd-kit/main/README.md)). The legacy docs describe the keyboard model: Space/Enter to pick up, arrow keys to move, Space/Enter to drop, Esc to cancel. Announcements are English-only by default and can be customized ([legacy accessibility](https://dndkit.com/legacy/guides/accessibility/)).
- **Performance.** The README claims it was "built with performance in mind" but gives no numbers ([README](https://raw.githubusercontent.com/clauderic/dnd-kit/main/README.md)). The guide updates column order in `onDragEnd`, not `onDragOver`, to avoid re-renders during a drag ([guide](https://dndkit.com/react/guides/multiple-sortable-lists/)). A few hundred cards should be fine if each card is memoized; this is not benchmarked.
- **Peer dependencies.** React `^18 || ^19` ([npm registry](https://registry.npmjs.org/@dnd-kit/react)).

### Atlassian Pragmatic drag and drop
- **What it is.** A low-level toolkit on the browser's native drag-and-drop API ([README](https://raw.githubusercontent.com/atlassian/pragmatic-drag-and-drop/main/README.md)):
  - core about 4.7 kB
  - works with any framework
  - used in Trello, Jira and Confluence
  - full feature support in Firefox, Safari, Chrome, iOS and Android
  - supports virtualization
- **Maintenance.** Active. 4.0.0 only removed deprecated re-export shims; 3.0.0 added new entry-point paths ([CHANGELOG](https://unpkg.com/@atlaskit/pragmatic-drag-and-drop@4.0.0/CHANGELOG.md)). The registry shows activity on 2026-11-19 ([npm registry](https://registry.npmjs.org/@atlaskit/pragmatic-drag-and-drop)).
- **Accessibility.** "The core package does not enable accessible controls automatically." The guidelines say:
  - "Always provide alternatives to dragging" (action menus)
  - announce results with the live-region package
  - recommend *not* using arrow keys

  Source: [a11y guidelines](https://atlassian.design/components/pragmatic-drag-and-drop/accessibility-guidelines/).
- **Native-drag limits.** You cannot control the drag preview's opacity or shadow, and the browser controls the cursor ([constraints](https://atlassian.design/components/pragmatic-drag-and-drop/web-platform-design-constraints)). The design avoids animations to stay fast ([Atlassian blog](https://www.atlassian.com/blog/design/designed-for-delight-built-for-performance)).
- **Cost for Ashlog.** It has no React-specific hooks, so the cell logic and the keyboard alternative would be our own code.

### @hello-pangea/dnd
- **Status.** Community fork of react-beautiful-dnd, with React 18/19 peer dependencies. Last release 18.0.1 on 2025-02-09 ([npm registry](https://registry.npmjs.org/@hello-pangea/dnd)). The original author no longer maintains it and Atlassian is not involved ([README](https://raw.githubusercontent.com/hello-pangea/dnd/main/README.md)).
- **Strengths.** Very good keyboard and screen-reader support, touch, multiple lists, and virtual lists ("10,000 items @ 60fps").
- **Limits.** "Grid layouts are not supported (yet)" ([README](https://raw.githubusercontent.com/hello-pangea/dnd/main/README.md)). Swimlanes made of vertical-list cells would work, but the slow release pace makes it a poor bet for a new project.

### Others
- **react-aria-components** (1.23.0, released 2026-12-02; [npm registry](https://registry.npmjs.org/react-aria-components)) has accessible drag and drop for its collection components ([React Aria blog](https://react-aria.adobe.com/blog/drag-and-drop)). It would be a fit only if Ashlog adopted React Aria as its component library.

## Testing with Playwright
- **API.** Playwright's `locator.dragTo()` hovers, presses, moves and releases. For finer control, use `hover` / `mouse.down` / `mouse.move` / `mouse.up`. If the page relies on `dragover`, you need at least two moves over the target ([Playwright input docs](https://playwright.dev/docs/input)).
- **Native-drag automation is fragile in Firefox.** Firefox bug 1515879, "HTML5 drag and drop doesn't work" under WebDriver/Marionette, is still open; it notes Playwright's BiDi drag tests fail ([Bugzilla](https://bugzilla.mozilla.org/show_bug.cgi?id=1515879)). This counts against Pragmatic DnD. Run drag-and-drop end-to-end tests on Chromium.
- **dnd-kit path (my practice, not from docs).**
  - Write a `dragCard(page, cardId, cellId)` helper that uses `mouse.down`, several `mouse.move` steps, then `mouse.up`. dnd-kit's activation distance needs real movement.
  - Add a keyboard-path test: focus the card, press Space, press arrow keys, press Space. It also checks accessibility.
  - Assert on the persisted API state, not just the DOM.

## Surrounding UI choices
- **Current versions.** Vite 8.4.1 (2026-12-02) and React 19.3.1 (2026-10-14) ([vite](https://registry.npmjs.org/vite), [react](https://registry.npmjs.org/react)). All three DnD candidates accept React 19 as a peer dependency (npm registry links above).
- **shadcn/ui.** It works with Vite through Tailwind's `@tailwindcss/vite` plugin and `shadcn init`. It copies component source into `@/components/ui` ([shadcn Vite docs](https://ui.shadcn.com/docs/installation/vite)). It ships no board drag and drop, so it combines cleanly with dnd-kit. Its menu components can host the "Move to..." action menu, which is good practice whichever library we pick.
- **TanStack Query** 5.108.5 accepts React `^18 || ^19` ([npm registry](https://registry.npmjs.org/@tanstack/react-query)). Pattern:
  - keep local board state during the drag
  - send the mutation on `onDragEnd`
  - apply an optimistic cache update and roll back on error
  - keep your own state changes made during `onDragOver` separate from the query cache until the drop

## Sources
- https://registry.npmjs.org/@dnd-kit/react , https://registry.npmjs.org/@dnd-kit/core , https://registry.npmjs.org/@atlaskit/pragmatic-drag-and-drop , https://registry.npmjs.org/@hello-pangea/dnd , https://registry.npmjs.org/react-aria-components , https://registry.npmjs.org/react , https://registry.npmjs.org/vite , https://registry.npmjs.org/@tanstack/react-query
- https://raw.githubusercontent.com/clauderic/dnd-kit/main/README.md
- https://dndkit.com/ ; https://dndkit.com/react/guides/multiple-sortable-lists/ ; https://dndkit.com/legacy/guides/accessibility/
- https://raw.githubusercontent.com/atlassian/pragmatic-drag-and-drop/main/README.md
- https://unpkg.com/@atlaskit/pragmatic-drag-and-drop@4.0.0/CHANGELOG.md
- https://atlassian.design/components/pragmatic-drag-and-drop/accessibility-guidelines/
- https://atlassian.design/components/pragmatic-drag-and-drop/web-platform-design-constraints
- https://www.atlassian.com/blog/design/designed-for-delight-built-for-performance
- https://raw.githubusercontent.com/hello-pangea/dnd/main/README.md
- https://react-aria.adobe.com/blog/drag-and-drop
- https://playwright.dev/docs/input
- https://bugzilla.mozilla.org/show_bug.cgi?id=1515879
- https://ui.shadcn.com/docs/installation/vite
