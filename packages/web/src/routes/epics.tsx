import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { EpicNotes } from "@/components/epic-notes.tsx";
import { EpicProgressBar } from "@/components/epic-progress.tsx";
import { EpicTickets } from "@/components/epic-tickets.tsx";
import { EpicUpdates, LatestUpdate } from "@/components/epic-updates.tsx";
import { StatusPill, TypeIcon } from "@/components/issue-badges.tsx";
import { DescriptionEditor, TitleEditor } from "@/components/issue-edit.tsx";
import { Fields } from "@/components/issue-view.tsx";
import { boardViewQuery, epicNotesQuery, issueQuery, issueTreeQuery } from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";
import { IssueModal } from "./issue-list.tsx";

// The Epics view and the epic page (docs/ui/epic-page.md). The Tickets view is
// epic-tickets.tsx, the Updates view epic-updates.tsx, and Decisions, Risks and
// Learnings are epic-notes.tsx.

export const EPIC_TABS = ["tickets", "updates", "risks", "decisions", "learnings"] as const;
export type EpicTab = (typeof EPIC_TABS)[number];

const TAB_LABELS: Record<EpicTab, string> = {
  tickets: "Tickets",
  updates: "Updates",
  risks: "Risks",
  decisions: "Decisions",
  learnings: "Learnings",
};

const NOTE_KIND = { risks: "risk", decisions: "decision", learnings: "learning" } as const;

/** The board's epics by rank, each with its progress, linking to its page. */
export function EpicsPage({ boardKey }: { boardKey: string }) {
  // The Board view already carries every epic with its progress, in rank order.
  const view = useQuery(boardViewQuery(boardKey));
  const epics = view.data?.rows.flatMap((r) => (r.epic ? [r.epic] : [])) ?? [];
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">Epics</h1>
      {view.isPending ? (
        <p className="text-sm text-muted-foreground">Loading the epics…</p>
      ) : view.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load the epics: {view.error.message}
        </p>
      ) : epics.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No epics yet. Create one with the ticket type Epic.
        </p>
      ) : (
        <ul aria-label="Epics" className="flex flex-col rounded-md border border-border">
          {epics.map((epic) => {
            const { done, total } = epic.progress;
            return (
              <li
                key={epic.key}
                className="flex items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0"
              >
                <TypeIcon type="epic" />
                <span className="font-mono text-xs text-muted-foreground">{epic.key}</span>
                <Link
                  to="/b/$key/epics/$epic"
                  params={{ key: boardKey, epic: epic.key }}
                  className="min-w-0 flex-1 truncate font-medium hover:underline"
                >
                  {epic.title}
                </Link>
                <span className="text-xs whitespace-nowrap text-muted-foreground">
                  {done} of {total} done
                </span>
                <StatusPill status={epic.status} category={epic.statusCategory} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * One epic's page: laid out like an issue, then epic progress and the tab
 * bar. `issue` names a ticket open in the shared issue view over it.
 */
export function EpicPage(props: {
  boardKey: string;
  epicKey: string;
  tab: EpicTab;
  issue: string | undefined;
}) {
  const { boardKey, epicKey, tab } = props;
  const query = useQuery(issueQuery(epicKey));
  const tree = useQuery(issueTreeQuery(epicKey));
  const notes = useQuery(epicNotesQuery(epicKey));
  const navigate = useNavigate();
  const epic = query.data;

  if (!epic) {
    return query.isError ? (
      <p role="alert" className="text-sm text-destructive">
        Could not load {epicKey}: {query.error.message}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading {epicKey}…</p>
    );
  }
  if (epic.type !== "epic") {
    return (
      <section className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{epic.key} is not an epic</h1>
        <Link
          to="/b/$key/list"
          params={{ key: boardKey }}
          search={{ issue: epic.key }}
          className="text-sm underline"
        >
          Open it in the list
        </Link>
      </section>
    );
  }

  const noteCount = (kind: string) => notes.data?.filter((n) => n.kind === kind).length;
  const counts: Partial<Record<EpicTab, number | undefined>> = {
    tickets: tree.data?.children.length,
    updates: noteCount("update"),
    risks: noteCount("risk"),
    decisions: noteCount("decision"),
    learnings: noteCount("learning"),
  };
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_17rem]">
      <div className="flex min-w-0 flex-col gap-5">
        <TitleEditor key={epic.key} issue={epic} icon={<TypeIcon type="epic" />} />
        <DescriptionEditor key={epic.key} issue={epic} />
        {epic.epicProgress && <EpicProgressBar progress={epic.epicProgress} />}
        <div role="tablist" aria-label="Epic views" className="flex gap-1 border-b border-border">
          {EPIC_TABS.map((t) => (
            <Link
              key={t}
              role="tab"
              aria-selected={t === tab}
              to="/b/$key/epics/$epic"
              params={{ key: boardKey, epic: epic.key }}
              search={{ tab: t }}
              className={cn(
                "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-sm",
                t === tab
                  ? "border-primary font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {TAB_LABELS[t]}
              {counts[t] !== undefined && (
                <span className="rounded bg-secondary px-1.5 text-xs">{counts[t]}</span>
              )}
            </Link>
          ))}
        </div>
        <div role="tabpanel" aria-label={TAB_LABELS[tab]}>
          {tab === "tickets" ? (
            <EpicTickets epic={epic} />
          ) : tab === "updates" ? (
            <EpicUpdates boardKey={boardKey} epicKey={epic.key} />
          ) : (
            <EpicNotes key={tab} boardKey={boardKey} epicKey={epic.key} kind={NOTE_KIND[tab]} />
          )}
        </div>
      </div>
      <aside aria-label="Details" className="flex flex-col gap-2.5">
        <Fields issue={epic} modal />
        <LatestUpdate boardKey={boardKey} epicKey={epic.key} />
        <p className="text-xs text-muted-foreground">Created {ago(epic.createdAt, new Date())}</p>
      </aside>
      {props.issue && (
        <IssueModal
          key={props.issue}
          issueKey={props.issue}
          onClose={() =>
            navigate({
              to: "/b/$key/epics/$epic",
              params: { key: boardKey, epic: epic.key },
              search: { tab },
            })
          }
        />
      )}
    </div>
  );
}
