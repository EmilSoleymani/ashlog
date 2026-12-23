import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, ChevronRight, Search, User } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { FilterChip } from "@/components/filter-chip.tsx";
import { StatusPill, TypeIcon } from "@/components/issue-badges.tsx";
import { IssueView } from "@/components/issue-view.tsx";
import { PullRequestBadge, ReworkBadge } from "@/components/pull-request-badges.tsx";
import { QuickCreate } from "@/components/quick-create.tsx";
import { filterSearch, TICKET_TYPES } from "@/lib/list-search.ts";
import {
  boardsQuery,
  epicsQuery,
  type IssueRow,
  issueRowsQuery,
  type RowFilters,
} from "@/lib/queries.ts";
import { isTyping } from "@/lib/shortcuts.ts";
import { cn } from "@/lib/utils.ts";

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
  /** How many issues sit under the epic, whatever the filters; null for No epic. */
  size: number | null;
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
      group = {
        key,
        title: row.epic?.title ?? "No epic",
        size: row.epic?.issues ?? null,
        epic: undefined,
        rows: [],
      };
      groups.push(group);
    }
    if (row.key === key) group.epic = row;
    else group.rows.push(row);
  }
  return groups;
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

/** Opens the issue in the side panel; it stretches over its whole row. */
function OpenLink(props: { boardKey: string; issueKey: string; children: ReactNode }) {
  return (
    <Link
      to="/b/$key/list"
      params={{ key: props.boardKey }}
      search={(prev) => ({ ...prev, issue: props.issueKey, modal: undefined })}
      className="truncate outline-none after:absolute after:inset-0 focus-visible:underline"
    >
      {props.children}
    </Link>
  );
}

interface RowProps {
  row: IssueRow;
  epicKey: string | null;
  boardKey: string;
  open: string | undefined;
}

function Row({ row, epicKey, boardKey, open }: RowProps) {
  // Under its epic a story needs no parent; a sub-issue shows the issue above it.
  const parent = row.parentKey !== null && row.parentKey !== epicKey ? row.parentKey : null;
  return (
    <li
      aria-label={`${row.key} ${row.title}`}
      aria-current={open === row.key || undefined}
      className={cn(
        "relative flex items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50",
        open === row.key && "bg-accent",
      )}
    >
      <TypeIcon type={row.type} />
      <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{row.key}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {parent && (
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{parent} /</span>
        )}
        <OpenLink boardKey={boardKey} issueKey={row.key}>
          {row.title}
        </OpenLink>
        {row.blocked && (
          <span
            className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive"
            title={`Blocked by ${row.blockedBy.join(", ")}`}
          >
            Blocked by {row.blockedBy.join(", ")}
          </span>
        )}
      </span>
      {row.needsRework && <ReworkBadge />}
      <PullRequestBadge pulls={row.linkedPullRequests} />
      <ClaimTag row={row} />
      <StatusPill status={row.status} category={row.statusCategory} />
    </li>
  );
}

const issues = (n: number) => `${n} ${n === 1 ? "issue" : "issues"}`;

/**
 * Whether a group starts collapsed: an epic shown only for itself (Type=Epic, a
 * search for its title) while the filters hide every issue under it.
 */
const startsCollapsed = (group: Group) => group.rows.length === 0 && (group.size ?? 0) > 0;

interface GroupProps {
  group: Group;
  boardKey: string;
  open: string | undefined;
  collapsed: boolean;
  onToggle: () => void;
  /** False while the group may go on into the next page, so the hidden count is not known yet. */
  complete: boolean;
}

function GroupSection(props: GroupProps) {
  const { group, boardKey, open, collapsed } = props;
  const name = group.key ? `${group.key} ${group.title}` : "No epic";
  // Filters stay strict inside an expanded group: the rest is only counted.
  const hidden = group.size === null || !props.complete ? 0 : group.size - group.rows.length;
  return (
    <section aria-label={name} className="overflow-hidden rounded-lg border border-border">
      <h2
        className={cn(
          "relative flex items-center gap-3 bg-muted/60 px-3 py-2 text-sm font-medium",
          group.key !== null && open === group.key && "bg-accent",
        )}
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${name}`}
          onClick={props.onToggle}
          className="relative z-10 -ml-1 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronRight
            className={cn("size-4 transition-transform", !collapsed && "rotate-90")}
            aria-hidden
          />
        </button>
        {group.key ? <TypeIcon type="epic" /> : null}
        {group.key && (
          <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{group.key}</span>
        )}
        <span className="flex min-w-0 flex-1">
          {group.key ? (
            <OpenLink boardKey={boardKey} issueKey={group.key}>
              {group.title}
            </OpenLink>
          ) : (
            group.title
          )}
        </span>
        {collapsed && (
          <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {issues(group.size ?? group.rows.length)}
          </span>
        )}
        {group.epic && (
          <StatusPill status={group.epic.status} category={group.epic.statusCategory} />
        )}
      </h2>
      {collapsed ? null : group.rows.length ? (
        <>
          <ul>
            {group.rows.map((row) => (
              <Row key={row.key} row={row} epicKey={group.key} boardKey={boardKey} open={open} />
            ))}
          </ul>
          {hidden > 0 && (
            <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
              {hidden === 1
                ? "1 more issue in this epic doesn't match."
                : `${hidden} more issues in this epic don't match.`}
            </p>
          )}
        </>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground">
          {hidden > 0
            ? `${issues(hidden)} in this epic, none match.`
            : "No issues in this epic yet."}
        </p>
      )}
    </section>
  );
}

/** True when a key press is meant for a text field, not a shortcut. */
interface IssueListProps {
  boardKey: string;
  /** The issue open in the issue view, if any. */
  issue: string | undefined;
  /** Show it in the modal instead of the side panel. */
  modal: boolean;
  /** The filter chips' picks, from the address. */
  filters: RowFilters;
}

/**
 * A board's List view (docs/ui/issue-list.md decisions 1, 3 and 4): issues
 * grouped by epic, with the open issue in a side panel or a centered modal.
 */
export function IssueList({ boardKey, issue, modal, filters }: IssueListProps) {
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const rows = useInfiniteQuery(issueRowsQuery(boardKey, q, filters));
  const board = useQuery(boardsQuery).data?.find((b) => b.key === boardKey);
  const epics = useQuery(epicsQuery(boardKey)).data ?? [];
  const filtered = filters.type.length + filters.status.length + filters.epic.length > 0;
  const all = rows.data?.pages.flatMap((p) => p.rows) ?? [];
  const groups = groupRows(all);
  // Groups the person opened or closed; a new search or filter starts from the defaults.
  const view = JSON.stringify([q, filters]);
  const [toggles, setToggles] = useState<{ view: string; groups: Record<string, boolean> }>({
    view,
    groups: {},
  });
  const toggled = toggles.view === view ? toggles.groups : {};
  const isCollapsed = (g: Group) => toggled[g.key ?? ""] ?? startsCollapsed(g);
  const toggle = (g: Group) =>
    setToggles({ view, groups: { ...toggled, [g.key ?? ""]: !isCollapsed(g) } });
  // The order j / k step through: the rows as shown, epics included.
  const order = groups.flatMap((g) => [
    ...(g.epic ? [g.epic.key] : []),
    ...(isCollapsed(g) ? [] : g.rows.map((r) => r.key)),
  ]);

  const navigate = useNavigate();
  const show = (key: string | undefined, inModal = false) =>
    navigate({
      to: "/b/$key/list",
      params: { key: boardKey },
      search: (prev) => ({ ...prev, issue: key, modal: key && inModal ? true : undefined }),
    });
  const filter = (next: Partial<RowFilters>) =>
    navigate({
      to: "/b/$key/list",
      params: { key: boardKey },
      search: (prev) => ({ ...prev, ...filterSearch({ ...filters, ...next }) }),
    });
  const close = () => show(undefined);

  // Esc closes either container; j / k step through the list in the modal.
  const keys = useRef({ issue, modal, order, show });
  keys.current = { issue, modal, order, show };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { issue, modal, order, show } = keys.current;
      if (!issue || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey)
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        show(undefined);
        return;
      }
      if (!modal || isTyping(event.target) || (event.key !== "j" && event.key !== "k")) return;
      const at = order.indexOf(issue);
      const next = at === -1 ? undefined : order[at + (event.key === "j" ? 1 : -1)];
      if (next) show(next, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const list = (
    <section className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-4">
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
      <div role="toolbar" aria-label="Filters" className="flex flex-wrap items-center gap-2">
        <FilterChip
          name="Type"
          options={TICKET_TYPES.map(([value, label]) => ({ value, label }))}
          selected={filters.type}
          onChange={(type) => filter({ type })}
        />
        <FilterChip
          name="Status"
          options={[...(board?.columns ?? [])]
            .sort((a, b) => a.position - b.position)
            .map((c) => ({ value: c.id, label: c.name }))}
          selected={filters.status}
          onChange={(status) => filter({ status })}
        />
        <FilterChip
          name="Epic"
          options={epics.map((e) => ({ value: e.key, label: `${e.key} ${e.title}` }))}
          selected={filters.epic}
          onChange={(epic) => filter({ epic })}
        />
        {filtered && (
          <button
            type="button"
            onClick={() => filter({ type: [], status: [], epic: [] })}
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Clear filters
          </button>
        )}
      </div>
      <QuickCreate
        key={filters.type.join()}
        boardKey={boardKey}
        board={board}
        filters={filters}
        onCreated={(created) => show(created.key)}
      />
      {rows.isPending ? (
        <p className="text-sm text-muted-foreground">Loading issues…</p>
      ) : rows.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load issues: {rows.error.message}
        </p>
      ) : groups.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {q
            ? `No issues match "${q}".`
            : filtered
              ? "No issues match these filters."
              : "No issues on this board yet."}
        </p>
      ) : (
        groups.map((group) => (
          <GroupSection
            key={group.key ?? "none"}
            group={group}
            boardKey={boardKey}
            open={issue}
            collapsed={isCollapsed(group)}
            onToggle={() => toggle(group)}
            complete={group !== groups.at(-1) || !rows.hasNextPage}
          />
        ))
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

  if (!issue) return list;
  if (modal) {
    return (
      <>
        {list}
        <IssueModal issueKey={issue} onClose={close} />
      </>
    );
  }
  return (
    <div className="flex items-start gap-4">
      {list}
      <aside
        aria-label={`Issue ${issue}`}
        className="sticky top-0 max-h-[calc(100vh-3rem)] w-[28rem] shrink-0 overflow-auto rounded-lg border border-border bg-background p-4"
      >
        <IssueView key={issue} issueKey={issue} modal={false} onClose={close} />
      </aside>
    </div>
  );
}

/**
 * The centered modal over the list. A native modal dialog keeps the list inert
 * behind it; clicking the backdrop closes it, as Esc does.
 */
export function IssueModal({ issueKey, onClose }: { issueKey: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the click only catches the backdrop; Esc closes it natively
    <dialog
      ref={ref}
      aria-label={`Issue ${issueKey}`}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="mx-auto my-8 max-h-[calc(100vh-4rem)] w-full max-w-5xl rounded-lg border border-border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <div className="p-6">
        <IssueView key={issueKey} issueKey={issueKey} modal onClose={onClose} />
      </div>
    </dialog>
  );
}
