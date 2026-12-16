import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, ChevronDown, ChevronRight, CircleHelp, User } from "lucide-react";
import { TypeIcon } from "@/components/issue-badges.tsx";
import { READINESS } from "@/components/issue-view.tsx";
import { type Move, MoveMenu, useBoardMoves } from "@/components/move-menu.tsx";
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
  view: BoardView;
  boardKey: string;
  now: Date;
  onMove: (move: Move) => void;
}

function Card({ card, epic, view, boardKey, now, onMove }: CardProps) {
  return (
    <li
      aria-label={`${card.key} ${card.title}`}
      className="relative flex flex-col gap-1.5 rounded-md border border-border bg-background p-2 text-sm shadow-xs hover:bg-accent/50"
    >
      <span className="flex items-center gap-1.5">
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

interface LaneProps {
  row: BoardRow;
  view: BoardView;
  boardKey: string;
  now: Date;
  collapsed: boolean;
  onToggle: () => void;
  onMove: (move: Move) => void;
}

function Lane({ row, view, boardKey, now, collapsed, onToggle, onMove }: LaneProps) {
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
        const cards = row.cards.filter((c) => c.columnId === column.id);
        return collapsed ? (
          <p key={column.id} className="px-2 pb-2 text-xs text-muted-foreground">
            <span className="sr-only">{column.name}: </span>
            {cards.length}
          </p>
        ) : (
          <ul
            key={column.id}
            aria-label={`${name}, ${column.name}`}
            className="flex min-h-12 flex-col gap-2 rounded-md bg-muted/30 p-1.5"
          >
            {cards.map((card) => (
              <Card
                key={card.key}
                card={card}
                epic={row.epic?.key ?? null}
                view={view}
                boardKey={boardKey}
                now={now}
                onMove={onMove}
              />
            ))}
          </ul>
        );
      })}
    </section>
  );
}

/** A board's Board view, with the issue open in the shared modal when `issue` is set. */
export function BoardPage({ boardKey, issue }: { boardKey: string; issue: string | undefined }) {
  const view = useQuery(boardViewQuery(boardKey));
  const { collapsed, toggle } = useCollapsed(boardKey);
  const navigate = useNavigate();
  const { move, toast } = useBoardMoves();
  const now = new Date();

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
        <div className="overflow-x-auto pb-2">
          <div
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
