# PROTOTYPE: app shell and navigation (#13)

Throwaway. Answers "how should moving around Ashlog feel?" for issue #13. Not production code, no tests, fake in-memory data. Do not build on it; the real web UI is rebuilt from the decisions recorded on #13.

Three shells around the same rough pages (list, board, epics, epic, questions, roster, PRs in flight):

- **A · Sidebar**: board switcher at the top of a left sidebar, board views and epics under it, an "All boards" section for questions, roster and PRs.
- **B · Top bar**: no sidebar. Board as a breadcrumb menu, views as tabs, agents and the question bell live in the header.
- **C · Board rail + palette**: one icon per board in a narrow rail, views as a segmented control, a floating create button, everything else through the palette.

Shared shortcuts: `⌘K`/`Ctrl K` palette, `C` new issue, `S` switch board, `1-9` jump to board, `G` then `L/B/E/Q/R/P`, `T` theme, `?` help. `←`/`→` or the pink bar switch variants (`?variant=A|B|C`).

```sh
pnpm install
pnpm dev     # http://localhost:5173/?variant=A
pnpm build   # dist/index.html, one self-contained file
```
