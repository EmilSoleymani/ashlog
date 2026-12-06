# PROTOTYPE: board with epic rows (#15)

Throwaway. Answers the design questions on issue #15: board layout with epic rows, how blocked cards are flagged, and what dragging a card across epic rows means.

Run: open `index.html` in a browser (double-click). No build, no data saved.

- Bottom bar, arrow keys or `#a` / `#b` / `#c` switch layouts: A epic swimlanes, B flat columns with epic chips, C epic rail with focus.
- Toolbar toggles mix with any layout: blocked style (badge, red flag + dim, sunk to bottom) and cross-epic drag (re-parent + undo, ask first, forbidden).
- The strip under the toolbar shows the patch each move would send.

Uses native HTML5 drag for speed; the real board uses `@dnd-kit/react` per ADR 0011.
