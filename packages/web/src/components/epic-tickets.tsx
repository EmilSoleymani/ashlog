import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, ChevronDown, ChevronRight, User } from "lucide-react";
import { useState } from "react";
import { StatusPill, TypeIcon } from "@/components/issue-badges.tsx";
import { AddSubIssue } from "@/components/issue-links.tsx";
import { type IssueDetail, issueTreeQuery, type TreeRow } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";

// The epic page's Tickets view (docs/ui/epic-page.md): the epic's children as
// a tree, sub-issues expandable under each. A row opens the shared issue view.

type Row = Omit<TreeRow, "children">;

const buttonClass = "rounded-md border border-border px-2 py-1 text-xs hover:bg-accent";

function SubIssueProgress({ done, total }: Row["subIssues"]) {
  if (!total) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <span
        role="progressbar"
        aria-label="Sub-issues done"
        aria-valuenow={done}
        aria-valuemin={0}
        aria-valuemax={total}
        className="h-1.5 w-10 overflow-hidden rounded-full bg-secondary"
      >
        <span
          className="block h-full bg-emerald-500"
          style={{ width: `${(done / total) * 100}%` }}
        />
      </span>
      {done}/{total}
    </span>
  );
}

function Claim({ row }: { row: Row }) {
  if (!row.claim) return null;
  const agent = row.claim.kind === "agent";
  const Icon = agent ? Bot : User;
  const who = agent && row.claimHarness ? `${row.claim.id} (${row.claimHarness})` : row.claim.id;
  return (
    <span
      className="flex max-w-40 shrink-0 items-center gap-1 text-xs text-muted-foreground"
      title={`Claimed by ${who}`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{who}</span>
    </span>
  );
}

function TicketRow(props: {
  row: Row;
  boardKey: string;
  epicKey: string;
  depth: 0 | 1;
  expanded?: boolean | undefined;
  onToggle?: (() => void) | undefined;
}) {
  const { row } = props;
  const Chevron = props.expanded ? ChevronDown : ChevronRight;
  return (
    <div
      className={cn(
        "flex items-center gap-2 border-b border-border px-2 py-1.5 text-sm hover:bg-accent/50",
        props.depth === 1 && "pl-14",
      )}
    >
      {props.depth === 0 &&
        (props.onToggle ? (
          <button
            type="button"
            onClick={props.onToggle}
            aria-expanded={props.expanded}
            aria-label={`${props.expanded ? "Collapse" : "Expand"} ${row.key}`}
            className="rounded p-0.5 hover:bg-accent"
          >
            <Chevron className="size-4" aria-hidden />
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        ))}
      <TypeIcon type={row.type} />
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{row.key}</span>
      <Link
        to="/b/$key/epics/$epic"
        params={{ key: props.boardKey, epic: props.epicKey }}
        search={(prev) => ({ ...prev, issue: row.key })}
        className={cn("min-w-0 flex-1 truncate hover:underline", !row.open && "line-through")}
      >
        {row.title}
      </Link>
      {row.blocked && (
        <span
          title={`Blocked by ${row.blockedBy.join(", ")}`}
          className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive"
        >
          Blocked
        </span>
      )}
      <SubIssueProgress {...row.subIssues} />
      <Claim row={row} />
      <StatusPill status={row.status} category={row.statusCategory} />
    </div>
  );
}

/** The Tickets view: Hide closed, Expand all, Collapse all, Add child issue, then the tree. */
export function EpicTickets({ epic }: { epic: IssueDetail }) {
  const tree = useQuery(issueTreeQuery(epic.key));
  const [hideClosed, setHideClosed] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const shown = (r: Row) => !hideClosed || r.open;
  const rows = (tree.data?.children ?? []).filter(shown);
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={hideClosed}
            onChange={(e) => setHideClosed(e.target.checked)}
            className="accent-primary"
          />
          Hide closed
        </label>
        <button
          type="button"
          className={buttonClass}
          onClick={() =>
            setExpanded(new Set(rows.filter((r) => r.children.length).map((r) => r.key)))
          }
        >
          Expand all
        </button>
        <button type="button" className={buttonClass} onClick={() => setExpanded(new Set())}>
          Collapse all
        </button>
      </div>
      <AddSubIssue key={epic.key} issue={epic} />
      {tree.isPending ? (
        <p className="text-sm text-muted-foreground">Loading the tickets…</p>
      ) : tree.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load the tickets: {tree.error.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {tree.data.children.length ? "Every issue in this epic is closed." : "No issues yet."}
        </p>
      ) : (
        <ul aria-label="Tickets" className="rounded-md border border-border border-b-0">
          {rows.map((row) => {
            const open = expanded.has(row.key);
            const subs = row.children.filter(shown);
            return (
              <li key={row.key} aria-label={`${row.key} ${row.title}`}>
                <TicketRow
                  row={row}
                  boardKey={epic.boardKey}
                  epicKey={epic.key}
                  depth={0}
                  expanded={open}
                  onToggle={row.children.length ? () => toggle(row.key) : undefined}
                />
                {open && subs.length > 0 && (
                  <ul aria-label={`Sub-issues of ${row.key}`}>
                    {subs.map((sub) => (
                      <li key={sub.key} aria-label={`${sub.key} ${sub.title}`}>
                        <TicketRow
                          row={sub}
                          boardKey={epic.boardKey}
                          epicKey={epic.key}
                          depth={1}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
