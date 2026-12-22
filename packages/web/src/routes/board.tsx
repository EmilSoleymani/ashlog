import { pointerIntersection } from "@dnd-kit/collision";
import { move as reorder } from "@dnd-kit/helpers";
import {
  type DragDropManager,
  DragDropProvider,
  type DragEndEvent,
  type DragMoveEvent,
  useDroppable,
} from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, ChevronDown, ChevronRight, CircleHelp, GripVertical, User } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { TypeIcon } from "@/components/issue-badges.tsx";
import { READINESS } from "@/components/issue-view.tsx";
import { type Move, MoveMenu, useBoardMoves } from "@/components/move-menu.tsx";
import { PullRequestBadge, ReworkBadge } from "@/components/pull-request-badges.tsx";
import { type Cells, cellId, cellsOf, dropMove, keyStep, type Step } from "@/lib/board-moves.ts";
import { type BoardCard, type BoardRow, type BoardView, boardViewQuery } from "@/lib/queries.ts";
import { stored, useStored } from "@/lib/stored.ts";
import { duration } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";
import { IssueModal } from "./issue-list.tsx";

// The Board view (docs/ui/board.md): status columns, one swimlane per epic by
// rank with No epic last, and a card per epic child or loose top-level issue.

type Epic = NonNullable<BoardRow["epic"]>;

const HEALTH: Record<NonNullable<Epic["health"]>, { label: string; style: string }> = {
  on_track: {
    label: "On track",
    style: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  at_risk: { label: "At risk", style: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  off_track: { label: "Off track", style: "bg-destructive/15 text-destructive" },
};

const NO_EPIC = "none";

/** The rows this viewer collapsed on a board, by epic key (or "none"), kept in the browser. */
function useCollapsed(boardKey: string) {
  const choice = stored<string>(`ashlog-board-collapsed:${boardKey}`);
  const keys = (useStored(choice) ?? "").split(",").filter(Boolean);
  const toggle = (row: string) =>
    choice.set((keys.includes(row) ? keys.filter((k) => k !== row) : [...keys, row]).join(","));
  return { collapsed: (row: string) => keys.includes(row), toggle };
}

function Badge(props: { className?: string; title?: string; children: React.ReactNode }) {
  return (
    <span
      title={props.title}
      className={cn(
        "rounded bg-secondary px-1.5 py-0.5 text-xs whitespace-nowrap text-secondary-foreground",
        props.className,
      )}
    >
      {props.children}
    </span>
  );
}

function ClaimLine({ card, now }: { card: BoardCard; now: Date }) {
  const claim = card.claim;
  if (!claim) return null;
  const agent = claim.kind === "agent";
  const Icon = agent ? Bot : User;
  const who = agent && card.claimHarness ? `${claim.id} (${card.claimHarness})` : claim.id;
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate" title={`Claimed by ${who}`}>
        {who}
      </span>
      {agent && <span className="shrink-0">· {duration(claim.since, now)}</span>}
      {card.claimStale && (
        <Badge
          className="bg-amber-500/15 text-amber-700 dark:text-amber-300"
          title="The agent's run has gone quiet"
        >
          Stale
        </Badge>
      )}
    </span>
  );
}

interface CardProps {
  card: BoardCard;
  epic: string | null;
  cell: string;
  index: number;
  view: BoardView;
  boardKey: string;
  now: Date;
  onMove: (move: Move) => void;
}

function Card({ card, epic, cell, index, view, boardKey, now, onMove }: CardProps) {
  // Dragged by its grip, which is also the keyboard path: Space to pick up,
  // arrows to move between cells and rows, Space to drop, Escape to cancel.
  const sortable = useSortable({
    id: card.key,
    index,
    group: cell,
    type: "card",
    accept: "card",
  });
  return (
    <li
      ref={sortable.ref}
      data-dragging={sortable.isDragging || sortable.isDropping || undefined}
      aria-label={`${card.key} ${card.title}`}
      className={cn(
        "relative flex flex-col gap-1.5 rounded-md border border-border bg-background p-2 text-sm shadow-xs hover:bg-accent/50",
        sortable.isDragging && "z-20 shadow-lg ring-2 ring-ring",
      )}
    >
      <span className="flex items-center gap-1.5">
        <button
          ref={sortable.handleRef}
          type="button"
          aria-label={`Drag ${card.key}`}
          className="relative z-10 -ml-1 cursor-grab touch-none rounded text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
        <TypeIcon type={card.type} />
        <span className="font-mono text-xs text-muted-foreground">{card.key}</span>
        {card.subIssues.total > 0 && (
          <span className="ml-auto text-xs text-muted-foreground">
            {card.subIssues.done}/{card.subIssues.total} sub
          </span>
        )}
        <span className={card.subIssues.total > 0 ? "" : "ml-auto"}>
          <MoveMenu view={view} card={card} epic={epic} onMove={onMove} />
        </span>
      </span>
      <Link
        to="/b/$key/board"
        params={{ key: boardKey }}
        search={{ issue: card.key }}
        className="line-clamp-3 outline-none after:absolute after:inset-0 focus-visible:underline"
      >
        {card.title}
      </Link>
      <span className="flex flex-wrap gap-1">
        {card.blocked && (
          <Badge className="bg-destructive/15 font-medium text-destructive">
            Blocked · {card.blockedBy.join(", ")}
          </Badge>
        )}
        {card.needsRework && <ReworkBadge />}
        <PullRequestBadge pulls={card.linkedPullRequests} />
        {card.openQuestions > 0 && (
          <Badge className="flex items-center gap-0.5" title="Open questions">
            <CircleHelp className="size-3" aria-hidden />
            {card.openQuestions} {card.openQuestions === 1 ? "question" : "questions"}
          </Badge>
        )}
        <Badge>{READINESS[card.readiness]}</Badge>
        <Badge title="Model tier">{card.modelTier}</Badge>
      </span>
      <ClaimLine card={card} now={now} />
    </li>
  );
}

function RowHeader({ epic, boardKey }: { epic: Epic | null; boardKey: string }) {
  if (!epic) return <span className="font-medium">No epic</span>;
  const { done, total } = epic.progress;
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <>
      <TypeIcon type="epic" />
      <span className="font-mono text-xs text-muted-foreground">{epic.key}</span>
      <Link
        to="/b/$key/board"
        params={{ key: boardKey }}
        search={{ issue: epic.key }}
        className="truncate font-medium hover:underline"
      >
        {epic.title}
      </Link>
      <span className="text-xs whitespace-nowrap text-muted-foreground">
        {done}/{total} done
      </span>
      <span
        role="progressbar"
        aria-label={`${epic.key} progress`}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-secondary"
      >
        <span className="block h-full bg-emerald-500" style={{ width: `${percent}%` }} />
      </span>
      {epic.blocked > 0 && (
        <Badge className="bg-destructive/15 text-destructive">{epic.blocked} blocked</Badge>
      )}
      {epic.health && (
        <Badge className={HEALTH[epic.health].style} title="Latest Update">
          {HEALTH[epic.health].label}
        </Badge>
      )}
    </>
  );
}

/** One epic's cell in one column: a drop target even when it is empty. */
function Cell(props: { id: string; label: string; size: number; children: React.ReactNode }) {
  // A cell counts only under the pointer. With cards in it, it ranks Low so the
  // card under the pointer sets the place; an empty one keeps the pointer's High,
  // beating the dragged card's own slot, which its shape still overlaps.
  const { ref, isDropTarget } = useDroppable({
    id: props.id,
    type: "cell",
    accept: "card",
    collisionDetector: pointerIntersection,
    ...(props.size > 0 && { collisionPriority: 1 }),
  });
  return (
    <ul
      ref={ref}
      aria-label={props.label}
      className={cn(
        "flex min-h-12 flex-col gap-2 rounded-md bg-muted/30 p-1.5",
        isDropTarget && "bg-accent/60",
      )}
    >
      {props.children}
    </ul>
  );
}

interface LaneProps {
  row: BoardRow;
  cells: Cells;
  cards: Map<string, BoardCard>;
  view: BoardView;
  boardKey: string;
  now: Date;
  collapsed: boolean;
  onToggle: () => void;
  onMove: (move: Move) => void;
}

function Lane(props: LaneProps) {
  const { row, view, boardKey, now, collapsed, onToggle, onMove } = props;
  const epic = row.epic?.key ?? null;
  const name = row.epic ? `${row.epic.key} ${row.epic.title}` : "No epic";
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <section aria-label={name} className="contents">
      <h2 className="sticky left-0 col-span-full flex min-w-0 items-center gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-sm">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${name}`}
          className="rounded p-0.5 hover:bg-accent"
        >
          <Chevron className="size-4" aria-hidden />
        </button>
        <RowHeader epic={row.epic} boardKey={boardKey} />
      </h2>
      {view.columns.map((column) => {
        const id = cellId(epic, column.id);
        const keys = props.cells[id] ?? [];
        return collapsed ? (
          <p key={column.id} className="px-2 pb-2 text-xs text-muted-foreground">
            <span className="sr-only">{column.name}: </span>
            {keys.length}
          </p>
        ) : (
          <Cell key={column.id} id={id} label={`${name}, ${column.name}`} size={keys.length}>
            {keys.map((key, index) => {
              const card = props.cards.get(key);
              return (
                card && (
                  <Card
                    key={key}
                    card={card}
                    epic={epic}
                    cell={id}
                    index={index}
                    view={view}
                    boardKey={boardKey}
                    now={now}
                    onMove={onMove}
                  />
                )
              );
            })}
          </Cell>
        );
      })}
    </section>
  );
}

/** The arrow key behind a keyboard drag's move, or null for any other move. */
function stepOf(event: DragMoveEvent): Step | null {
  const key = event.nativeEvent instanceof KeyboardEvent ? event.nativeEvent.code : "";
  const steps: Record<string, Step> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
  };
  return steps[key] ?? null;
}

/** Every card on the board by key. */
function cards(view: BoardView) {
  return new Map(view.rows.flatMap((row) => row.cards.map((card) => [card.key, card] as const)));
}

/** A board's Board view, with the issue open in the shared modal when `issue` is set. */
export function BoardPage({ boardKey, issue }: { boardKey: string; issue: string | undefined }) {
  const view = useQuery(boardViewQuery(boardKey));
  const { collapsed, toggle } = useCollapsed(boardKey);
  const navigate = useNavigate();
  const { move, toast } = useBoardMoves();
  const now = new Date();
  // While a card is dragged, and until its patch settles, the board shows these
  // cells instead of the server's. Clearing them shows the server's board again,
  // which is how a refused drop snaps back.
  const [dragged, setDragged] = useState<Cells | null>(null);
  const latest = useRef<Cells | null>(null);
  const drags = useRef(0); // A drop's answer must not end a drag that began after it.
  const show = (cells: Cells | null) => {
    latest.current = cells;
    setDragged(cells);
  };

  const onDragEnd = (event: DragEndEvent) => {
    const key = event.operation.source?.id;
    const drop =
      !event.canceled && view.data && latest.current && typeof key === "string"
        ? dropMove(view.data, latest.current, key)
        : null;
    const drag = drags.current;
    if (drop) move(drop, () => drags.current === drag && show(null));
    else show(null);
  };

  // Arrow keys walk the grid of cells in board order (see keyStep) instead of
  // dnd-kit's nearest-shape guess, which jumps rows when rows differ in height.
  const onDragMove = (event: DragMoveEvent, manager: DragDropManager) => {
    const step = stepOf(event);
    const source = event.operation.source;
    if (!step || !view.data || !latest.current || !isSortable(source)) return;
    event.preventDefault(); // Neither the sensor nor dnd-kit's sortable keys move it.
    const rows = view.data.rows.map((r) => r.epic?.key ?? null);
    const open = rows.filter((r) => !collapsed(r ?? NO_EPIC));
    const columns = view.data.columns.map((c) => c.id);
    const next = keyStep(latest.current, open, columns, String(source.id), step);
    if (!next) return;
    manager.collisionObserver.disable();
    align.current = () => {
      // dnd-kit keeps a hidden copy of the carried card in its place in the list.
      const slot = document.querySelector("[data-dnd-placeholder]")?.getBoundingClientRect();
      const shape = manager.dragOperation.shape?.current.boundingRectangle;
      if (slot && shape) {
        manager.actions.move({ by: { x: slot.left - shape.left, y: slot.top - shape.top } });
      }
      manager.actions.setDropTarget(source.id).then(() => manager.collisionObserver.enable());
    };
    show(next);
  };
  // After React moves a keyboard-carried card, and dnd-kit its hidden copy
  // after it, bring the carried card over its new slot.
  const align = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const run = align.current;
    align.current = null;
    if (!run || !dragged) return;
    const frame = requestAnimationFrame(run);
    return () => cancelAnimationFrame(frame);
  }, [dragged]);

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <h1 className="text-xl font-semibold">Board</h1>
      {view.isPending ? (
        <p className="text-sm text-muted-foreground">Loading the board…</p>
      ) : view.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load the board: {view.error.message}
        </p>
      ) : (
        <DragDropProvider
          onDragStart={() => {
            drags.current += 1;
            show(latest.current ?? cellsOf(view.data));
          }}
          onDragOver={(event) => {
            if (latest.current) show(reorder(latest.current, event));
          }}
          onDragMove={onDragMove}
          onDragEnd={onDragEnd}
        >
          <div className="overflow-x-auto pb-2">
            <div
              aria-busy={dragged !== null}
              className="grid gap-x-2 gap-y-2"
              style={{
                gridTemplateColumns: `repeat(${view.data.columns.length}, minmax(9rem, 1fr))`,
              }}
            >
              {view.data.columns.map((column) => (
                <div
                  key={column.id}
                  data-testid="board-column"
                  className="flex items-center justify-between px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
                >
                  <span>{column.name}</span>
                  <span>
                    {column.count}
                    <span className="sr-only"> cards</span>
                  </span>
                </div>
              ))}
              {view.data.rows.map((row) => {
                const id = row.epic?.key ?? NO_EPIC;
                return (
                  <Lane
                    key={id}
                    row={row}
                    cells={dragged ?? cellsOf(view.data)}
                    cards={cards(view.data)}
                    view={view.data}
                    boardKey={boardKey}
                    now={now}
                    collapsed={collapsed(id)}
                    onToggle={() => toggle(id)}
                    onMove={move}
                  />
                );
              })}
            </div>
          </div>
        </DragDropProvider>
      )}
      {toast}
      {issue && (
        <IssueModal
          key={issue}
          issueKey={issue}
          onClose={() => navigate({ to: "/b/$key/board", params: { key: boardKey }, search: {} })}
        />
      )}
    </section>
  );
}
