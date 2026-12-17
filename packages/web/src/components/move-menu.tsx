import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, MoreHorizontal, TriangleAlert, X } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, ok } from "@/lib/api.ts";
import { cellEdge, type Move, type MovePatch, placementOf } from "@/lib/board-moves.ts";
import type { BoardCard, BoardView, Issue } from "@/lib/queries.ts";

// A card's ⋯ Move to... menu (docs/ui/board.md): the non-drag path for every
// board move. Each choice is one PATCH /issues/{ref} (column, parent, place);
// the server enforces the hierarchy rules, and its refusals show in a toast.

export type { Move };

/** The menu's choices for a card in `epic`'s row, each as a Move. */
function choices(view: BoardView, card: BoardCard, epic: string | null) {
  const undo = placementOf(view, card, epic);
  const move = (patch: MovePatch, done: string): Move => ({ card, patch, undo, done });
  const columns = view.columns.map((column) => ({
    label: column.name,
    current: column.id === card.columnId,
    move: move(
      { columnId: column.id, position: cellEdge(view, card, epic, column.id, "top") },
      `Moved ${card.key} to ${column.name}.`,
    ),
  }));
  const epics = view.rows.map((row) => {
    const key = row.epic?.key ?? null;
    const name = row.epic ? `${row.epic.key} ${row.epic.title}` : "No epic";
    return {
      label: name,
      current: key === epic,
      move: move(
        { parent: key, position: cellEdge(view, card, key, card.columnId, "top") },
        `Moved ${card.key} to ${name}.`,
      ),
    };
  });
  const place = (["top", "bottom"] as const).map((edge) => ({
    label: edge === "top" ? "Top of cell" : "Bottom of cell",
    current: false,
    move: move(
      { position: cellEdge(view, card, epic, card.columnId, edge) },
      `Moved ${card.key} to the ${edge} of its cell.`,
    ),
  }));
  return [
    { group: "Column", items: columns },
    { group: "Epic", items: epics },
    { group: "Place", items: place },
  ];
}

/** The card last moved: a card that changed cell is a new element, which takes the focus back. */
let refocus: string | null = null;

const ITEMS = '[role="menuitem"]:not([disabled])';

/** The ⋯ button on a card and its Move to... menu, usable by keyboard alone. */
export function MoveMenu(props: {
  view: BoardView;
  card: BoardCard;
  epic: string | null;
  onMove: (move: Move) => void;
}) {
  const { card } = props;
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (refocus === card.key && document.activeElement === document.body) button.current?.focus();
  }, [card.key]);
  useEffect(() => {
    if (at) menu.current?.querySelector<HTMLElement>(ITEMS)?.focus();
  }, [at]);

  const open = () => {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 328));
    setAt({ top, left: Math.max(8, rect.right - 224) });
  };
  const close = (focus: boolean) => {
    setAt(null);
    if (focus) button.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => items[(n + items.length) % items.length]?.focus();
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else if (e.key === "Escape") close(true);
    else if (e.key === "Tab") close(false);
    else return;
    if (e.key !== "Tab") e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Move ${card.key}`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={() => (at ? close(false) : open())}
        className="relative z-10 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </button>
      {at && (
        <div
          ref={menu}
          role="menu"
          aria-label={`Move ${card.key} to`}
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!menu.current?.contains(next) && next !== button.current) close(false);
          }}
          style={at}
          className="fixed z-30 max-h-80 w-56 overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {choices(props.view, card, props.epic).map(({ group, items }) => (
            <fieldset key={group} className="min-w-0 border-0 py-0.5">
              <legend className="px-2 py-1 text-xs font-medium text-muted-foreground">
                {group}
              </legend>
              {items.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  disabled={item.current}
                  onClick={() => {
                    close(true);
                    refocus = card.key;
                    props.onMove(item.move);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:text-muted-foreground disabled:hover:bg-transparent"
                >
                  <span className="truncate">{item.label}</span>
                  {item.current && (
                    <Check className="ml-auto size-3.5 shrink-0" aria-label="current" />
                  )}
                </button>
              ))}
            </fieldset>
          ))}
        </div>
      )}
    </>
  );
}

/** What the board's toast shows after a move: what happened, or the server's refusal. */
type Notice =
  | { kind: "moved"; move: Move; warning: string | null }
  | { kind: "refused"; message: string };

/** A card's agent claim, said as the warning a move shows; null when no agent holds it. */
function claimWarning(card: BoardCard) {
  if (card.claim?.kind !== "agent") return null;
  const who = card.claimHarness ? `${card.claim.id} (${card.claimHarness})` : card.claim.id;
  return `${who} holds ${card.key}. The move keeps its claim.`;
}

/** Sends board moves, one PATCH each, and the toast that follows with Undo. */
export function useBoardMoves(): {
  move: (move: Move, settled?: () => void) => void;
  toast: ReactNode;
} {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<Notice | null>(null);
  const send = useMutation({
    mutationFn: async ({ key, patch }: { key: string; patch: MovePatch }) =>
      ok<Issue>(await api.issues[":ref"].$patch({ param: { ref: key }, json: patch })),
    onError: (err) => setNotice({ kind: "refused", message: err.message }),
    onSettled: () => queryClient.invalidateQueries(), // awaited before a mutate's own onSettled
  });

  // `settled` runs once the board has the server's answer, refused or not.
  const move = (m: Move, settled?: () => void) =>
    send.mutate(
      { key: m.card.key, patch: m.patch },
      {
        onSuccess: () => setNotice({ kind: "moved", move: m, warning: claimWarning(m.card) }),
        onSettled: () => settled?.(),
      },
    );
  const undo = (m: Move) =>
    send.mutate({ key: m.card.key, patch: m.undo }, { onSuccess: () => setNotice(null) });

  const dismiss = useCallback(() => setNotice(null), []);
  const toast = notice && (
    <Toast key={notice.kind === "moved" ? notice.move.done : notice.message} onDismiss={dismiss}>
      {notice.kind === "refused" ? (
        <p role="alert" className="text-destructive">
          {notice.message}
        </p>
      ) : (
        <div role="status" className="flex flex-col gap-1">
          <span className="flex items-center gap-3">
            {notice.move.done}
            <button
              type="button"
              disabled={send.isPending}
              onClick={() => undo(notice.move)}
              className="font-medium underline underline-offset-4"
            >
              Undo
            </button>
          </span>
          {notice.warning && (
            <span className="flex items-center gap-1 text-amber-700 dark:text-amber-300">
              <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
              {notice.warning}
            </span>
          )}
        </div>
      )}
    </Toast>
  );
  return { move, toast };
}

/** A notice in the corner that goes after a while or on Dismiss. */
function Toast(props: { onDismiss: () => void; children: ReactNode }) {
  const { onDismiss } = props;
  useEffect(() => {
    const timer = setTimeout(onDismiss, 10_000);
    return () => clearTimeout(timer);
  }, [onDismiss]);
  return (
    <div className="fixed right-4 bottom-4 z-30 flex max-w-md items-start gap-3 rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg">
      {props.children}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-accent"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
