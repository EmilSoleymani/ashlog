import { Link } from "@tanstack/react-router";
import { ChevronsUpDown, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Board } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";
import { useCommand } from "./shortcuts.tsx";

/** A board's badge: its key on a tile, the same in the sidebar and the rail. */
export function BoardBadge({ board, active }: { board: Board; active?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md px-1 font-mono text-[11px] font-semibold",
        active ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground",
      )}
    >
      {board.key.slice(0, 4)}
    </span>
  );
}

/** The current board's badge and name, opening a menu of every board. */
export function BoardSwitcher({
  boards,
  current,
}: {
  boards: Board[];
  current?: Board | undefined;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // `S` opens the menu with the first board focused, so Tab and Enter work.
  const [focusFirst, setFocusFirst] = useState(false);
  useCommand("board-switcher", () => {
    setOpen(true);
    setFocusFirst(true);
  });
  useEffect(() => {
    if (open && focusFirst) {
      ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
      setFocusFirst(false);
    }
  }, [open, focusFirst]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !ref.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-md p-1.5 text-left hover:bg-accent"
      >
        {current ? <BoardBadge board={current} active /> : null}
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">
          {current?.name ?? "No board yet"}
        </span>
        <ChevronsUpDown className="size-4 text-muted-foreground" aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Boards"
          className="absolute inset-x-0 top-full z-20 mt-1 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {boards.map((board, i) => (
            <Link
              key={board.key}
              role="menuitem"
              to="/b/$key/list"
              params={{ key: board.key }}
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
            >
              <BoardBadge board={board} active={board.key === current?.key} />
              <span className="flex-1 truncate">{board.name}</span>
              {i < 9 && <kbd className="text-xs text-muted-foreground">{i + 1}</kbd>}
            </Link>
          ))}
          <Link
            role="menuitem"
            to="/settings"
            search={{ new: true }}
            onClick={() => setOpen(false)}
            className="mt-1 flex items-center gap-2 border-t px-2 py-1.5 pt-2 text-sm hover:bg-accent"
          >
            <Plus className="size-4" aria-hidden /> New board
          </Link>
        </div>
      )}
    </div>
  );
}
