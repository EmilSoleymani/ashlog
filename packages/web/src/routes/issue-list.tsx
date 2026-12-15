import { useInfiniteQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Bot,
  Bug,
  FlaskConical,
  Layers,
  type LucideIcon,
  Search,
  SquareCheck,
  User,
} from "lucide-react";
import { useEffect, useState } from "react";
import { type IssueRow, issueRowsQuery } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";

const TYPES: Record<IssueRow["type"], { icon: LucideIcon; label: string; color: string }> = {
  epic: { icon: Layers, label: "Epic", color: "text-violet-500" },
  story: { icon: BookOpen, label: "Story", color: "text-emerald-500" },
  task: { icon: SquareCheck, label: "Task", color: "text-sky-500" },
  bug: { icon: Bug, label: "Bug", color: "text-red-500" },
  spike: { icon: FlaskConical, label: "Spike", color: "text-amber-500" },
};

const CATEGORY_STYLE: Record<IssueRow["statusCategory"], string> = {
  backlog: "bg-secondary text-secondary-foreground",
  todo: "bg-secondary text-secondary-foreground",
  in_progress: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  in_review: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  done: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  canceled: "bg-secondary text-muted-foreground line-through",
};

/** Waits for typing to pause before searching. */
function useDebounced(value: string, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

interface Group {
  /** The epic's key, or null for the No epic group. */
  key: string | null;
  title: string;
  /** The epic's own row, when it is on the page (it may not match a search). */
  epic: IssueRow | undefined;
  rows: IssueRow[];
}

/** Rows arrive sorted by group, so each change of epic starts a new group. */
function groupRows(rows: IssueRow[]): Group[] {
  const groups: Group[] = [];
  for (const row of rows) {
    const key = row.epic?.key ?? null;
    let group = groups.at(-1);
    if (!group || group.key !== key) {
      group = { key, title: row.epic?.title ?? "No epic", epic: undefined, rows: [] };
      groups.push(group);
    }
    if (row.key === key) group.epic = row;
    else group.rows.push(row);
  }
  return groups;
}

function TypeIcon({ type }: { type: IssueRow["type"] }) {
  const { icon: Icon, label, color } = TYPES[type];
  return (
    <span title={label} className="flex shrink-0 items-center">
      <Icon className={cn("size-4", color)} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function Status({ row }: { row: IssueRow }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap",
        CATEGORY_STYLE[row.statusCategory],
      )}
    >
      {row.status}
    </span>
  );
}

function ClaimTag({ row }: { row: IssueRow }) {
  if (!row.claim) return null;
  const agent = row.claim.kind === "agent";
  const Icon = agent ? Bot : User;
  const text = agent && row.claimHarness ? `${row.claim.id} (${row.claimHarness})` : row.claim.id;
  return (
    <span
      className="flex min-w-0 shrink items-center gap-1 text-xs text-muted-foreground"
      title={`Claimed by ${text}`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}

function Row({ row, epicKey }: { row: IssueRow; epicKey: string | null }) {
  // Under its epic a story needs no parent; a sub-issue shows the issue above it.
  const parent = row.parentKey !== null && row.parentKey !== epicKey ? row.parentKey : null;
  return (
    <li
      aria-label={`${row.key} ${row.title}`}
      className="flex items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50"
    >
      <TypeIcon type={row.type} />
      <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{row.key}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {parent && (
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{parent} /</span>
        )}
        <span className="truncate">{row.title}</span>
        {row.blocked && (
          <span
            className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive"
            title={`Blocked by ${row.blockedBy.join(", ")}`}
          >
            Blocked by {row.blockedBy.join(", ")}
          </span>
        )}
      </span>
      <ClaimTag row={row} />
      <Status row={row} />
    </li>
  );
}

function GroupSection({ group }: { group: Group }) {
  const name = group.key ? `${group.key} ${group.title}` : "No epic";
  return (
    <section aria-label={name} className="overflow-hidden rounded-lg border border-border">
      <h2 className="flex items-center gap-3 bg-muted/60 px-3 py-2 text-sm font-medium">
        {group.key ? <TypeIcon type="epic" /> : null}
        {group.key && (
          <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{group.key}</span>
        )}
        <span className="flex-1 truncate">{group.title}</span>
        {group.epic && <Status row={group.epic} />}
      </h2>
      {group.rows.length ? (
        <ul>
          {group.rows.map((row) => (
            <Row key={row.key} row={row} epicKey={group.key} />
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground">No issues in this epic yet.</p>
      )}
    </section>
  );
}

/** A board's List view (docs/ui/issue-list.md decision 1): issues grouped by epic. */
export function IssueList({ boardKey }: { boardKey: string }) {
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const rows = useInfiniteQuery(issueRowsQuery(boardKey, q));
  const all = rows.data?.pages.flatMap((p) => p.rows) ?? [];
  const groups = groupRows(all);

  return (
    <section className="mx-auto flex max-w-5xl flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold">List</h1>
        <label className="flex w-72 items-center gap-2 rounded-md border border-input px-2 py-1.5 text-sm focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label="Search issues"
            placeholder="Search by key or title"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
      {rows.isPending ? (
        <p className="text-sm text-muted-foreground">Loading issues…</p>
      ) : rows.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load issues: {rows.error.message}
        </p>
      ) : groups.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {q ? `No issues match "${q}".` : "No issues on this board yet."}
        </p>
      ) : (
        groups.map((group) => <GroupSection key={group.key ?? "none"} group={group} />)
      )}
      {rows.hasNextPage && (
        <button
          type="button"
          onClick={() => rows.fetchNextPage()}
          disabled={rows.isFetchingNextPage}
          className="self-center rounded-md border border-border px-4 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
        >
          {rows.isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      )}
    </section>
  );
}
