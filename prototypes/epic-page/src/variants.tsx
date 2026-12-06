// PROTOTYPE for #16. Three structurally different epic page layouts. Throwaway.
import { useState } from "react";
import type { Note, NoteKind } from "./data";
import { epic, kindsInOrder, plural, tickets } from "./data";
import type { CountMode } from "./widgets";
import { ActorChip, HealthBadge, kindIcon, Md, NoteCard, NotesPanel, ProgressBar, ReadinessText, StatusPill, TicketTree, TypeIcon, UpdateComposer } from "./widgets";

export interface VariantProps { notes: Note[]; add: (n: Note) => void }

function Breadcrumb() {
  return (
    <div className="mb-2 flex items-center gap-1.5 text-xs text-slate-500">
      <a href="#" className="hover:underline">Ashlog</a> / <a href="#" className="hover:underline">ASH board</a> / <TypeIcon type="Epic" /> <span className="font-mono">{epic.key}</span>
    </div>
  );
}
const latestUpdate = (notes: Note[]) => notes.filter((n) => n.kind === "Update").sort((a, b) => b.id - a.id)[0] as Extract<Note, { kind: "Update" }> | undefined;

function DetailsList() {
  const rows: [string, React.ReactNode][] = [
    ["Status", <StatusPill column={epic.column} category={epic.category} />],
    ["Readiness", <ReadinessText r={epic.readiness} />],
    ["Model tier", <span className="text-sm">{epic.tier} <span className="text-xs text-slate-400">(children inherit)</span></span>],
    ["Labels", <span className="flex gap-1">{epic.labels.map((l) => <span key={l} className="rounded bg-slate-100 px-1.5 text-xs">{l}</span>)}</span>],
    ["Repos", <span className="text-xs">{epic.repos.join(", ")}</span>],
    ["Created", <span className="text-sm">{epic.created} by <ActorChip a={epic.createdBy} small /></span>],
  ];
  return (
    <dl className="space-y-2.5">
      {rows.map(([k, v]) => <div key={k} className="grid grid-cols-[6.5rem_1fr] items-center"><dt className="text-xs font-medium text-slate-500">{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// A: Atlassian-faithful. Ticket-like main column, details sidebar, one tabbed
// section under the description with five views.
// ---------------------------------------------------------------------------
export function VariantA({ notes, add }: VariantProps) {
  const [tab, setTab] = useState<"Tickets" | NoteKind>("Tickets");
  const [mode, setMode] = useState<CountMode>("children");
  const tabs = ["Tickets", ...kindsInOrder] as const;
  const count = (t: (typeof tabs)[number]) => (t === "Tickets" ? tickets.length : notes.filter((n) => n.kind === t).length);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-[1fr_18rem] gap-8 p-6">
      <main className="min-w-0">
        <Breadcrumb />
        <h1 className="mb-4 text-2xl font-semibold text-slate-900">{epic.title}</h1>
        <h3 className="mb-1 text-sm font-semibold text-slate-700">Description</h3>
        <Md text={epic.description} />
        <div className="mt-6 mb-3"><ProgressBar tickets={tickets} mode={mode} setMode={setMode} /></div>
        <div className="mb-4 flex gap-1 border-b border-slate-200">
          {tabs.map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? "border-blue-600 font-semibold text-blue-700" : "border-transparent text-slate-600 hover:text-slate-900"}`}>
              {t === "Tickets" ? "Tickets" : plural[t]} <span className="ml-1 rounded-full bg-slate-100 px-1.5 text-xs text-slate-500">{count(t)}</span>
            </button>
          ))}
        </div>
        {tab === "Tickets" ? <TicketTree tickets={tickets} dense /> : <NotesPanel kind={tab} notes={notes} add={add} />}
      </main>
      <aside className="space-y-4 pt-8">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold text-slate-700">Details</h3>
          <DetailsList />
        </div>
        {latestUpdate(notes) && (
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <h3 className="mb-2 flex items-center justify-between text-sm font-semibold text-slate-700">Latest update <HealthBadge h={latestUpdate(notes)!.health} /></h3>
            <p className="line-clamp-4 text-xs text-slate-600">{latestUpdate(notes)!.body}</p>
            <button onClick={() => setTab("Update")} className="mt-1 text-xs text-blue-600 hover:underline">All updates</button>
          </div>
        )}
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// B: Split workspace. Tickets always visible on the left; the four note kinds
// share one right-hand feed with filter chips instead of tabs.
// ---------------------------------------------------------------------------
export function VariantB({ notes, add }: VariantProps) {
  const [filter, setFilter] = useState<"All" | NoteKind>("All");
  const [mode, setMode] = useState<CountMode>("all");
  const [descOpen, setDescOpen] = useState(false);
  const feed = notes.filter((n) => filter === "All" || n.kind === filter).sort((a, b) => b.id - a.id);
  return (
    <div className="flex h-screen flex-col">
      <header className="border-b border-slate-200 bg-white px-6 py-3">
        <Breadcrumb />
        <div className="flex items-start gap-4">
          <h1 className="text-xl font-semibold text-slate-900">{epic.title}</h1>
          <StatusPill column={epic.column} category={epic.category} />
          <span className="flex-1" />
          {latestUpdate(notes) && <HealthBadge h={latestUpdate(notes)!.health} />}
        </div>
        <div className={`relative mt-2 max-w-3xl overflow-hidden ${descOpen ? "" : "max-h-12"}`}>
          <Md text={epic.description} />
          {!descOpen && <div className="absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-white" />}
        </div>
        <button onClick={() => setDescOpen(!descOpen)} className="text-xs text-blue-600">{descOpen ? "Show less" : "Show full description"}</button>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[1fr_26rem]">
        <section className="min-w-0 overflow-auto p-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Tickets</h2>
          <div className="mb-4"><ProgressBar tickets={tickets} mode={mode} setMode={setMode} /></div>
          <TicketTree tickets={tickets} />
        </section>
        <section className="overflow-auto border-l border-slate-200 bg-slate-100/60 p-4">
          <div className="mb-3 flex flex-wrap gap-1">
            {(["All", ...kindsInOrder] as const).map((k) => (
              <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-2.5 py-1 text-xs ${filter === k ? "bg-slate-800 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}>
                {k === "All" ? "All notes" : `${kindIcon[k]} ${plural[k]}`} <span className="opacity-60">{k === "All" ? notes.length : notes.filter((n) => n.kind === k).length}</span>
              </button>
            ))}
          </div>
          {filter === "All" ? (
            <div className="space-y-3">
              <AddMenu add={add} />
              {feed.map((n) => <NoteCard key={n.id} n={n} showKind />)}
            </div>
          ) : <NotesPanel kind={filter} notes={notes} add={add} />}
        </section>
      </div>
    </div>
  );
}
function AddMenu({ add }: { add: (n: Note) => void }) {
  const [kind, setKind] = useState<NoteKind | null>(null);
  if (kind) return <NotesPanelInline kind={kind} add={(n) => { add(n); setKind(null); }} cancel={() => setKind(null)} />;
  return (
    <div className="flex flex-wrap gap-1">
      {kindsInOrder.map((k) => <button key={k} onClick={() => setKind(k)} className="rounded border border-dashed border-slate-300 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50">+ {k}</button>)}
    </div>
  );
}
function NotesPanelInline({ kind, add, cancel }: { kind: NoteKind; add: (n: Note) => void; cancel: () => void }) {
  // reuse the panel's form by rendering a panel scoped to an empty list
  return kind === "Update" ? <UpdateComposer autoFocus onPost={add} onCancel={cancel} /> : <NotesPanel kind={kind} notes={[]} add={add} />;
}

// ---------------------------------------------------------------------------
// C: Status report. Health and the latest update lead; a progress summary per
// status category and open risks sit above the tabs. Optimised for "how is
// this epic doing?" before "what's in it?".
// ---------------------------------------------------------------------------
export function VariantC({ notes, add }: VariantProps) {
  const [tab, setTab] = useState<"Tickets" | NoteKind>("Update");
  const [mode, setMode] = useState<CountMode>("children");
  const [composing, setComposing] = useState(false);
  const last = latestUpdate(notes);
  const openRisks = notes.filter((n) => n.kind === "Risk" && n.state === "Open");
  const proposed = notes.filter((n) => n.kind === "Decision" && n.state === "Proposed");
  return (
    <div className="mx-auto max-w-5xl p-6">
      <Breadcrumb />
      <div className="mb-1 flex items-center gap-3">
        <h1 className="text-2xl font-semibold text-slate-900">{epic.title}</h1>
        <StatusPill column={epic.column} category={epic.category} />
      </div>
      <details className="mb-5 text-sm">
        <summary className="cursor-pointer text-slate-500">Description</summary>
        <div className="mt-2"><Md text={epic.description} /></div>
      </details>

      <div className={`mb-4 rounded-xl p-5 ring-1 ${last?.health === "At risk" ? "bg-amber-50 ring-amber-200" : last?.health === "Off track" ? "bg-red-50 ring-red-200" : "bg-emerald-50 ring-emerald-200"}`}>
        <div className="mb-2 flex items-center gap-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Latest update</span>
          {last && <HealthBadge h={last.health} />}
          {last && <ActorChip a={last.author} small />}
          <span className="text-xs text-slate-400">{last?.date}</span>
          <span className="flex-1" />
          {!composing && <button onClick={() => setComposing(true)} className="rounded bg-blue-600 px-3 py-1 text-sm font-medium text-white">Post update</button>}
        </div>
        {composing ? <UpdateComposer autoFocus onPost={(n) => { add(n); setComposing(false); }} onCancel={() => setComposing(false)} /> : last && <Md text={last.body} />}
      </div>

      <div className="mb-6 grid grid-cols-4 gap-3">
        <div className="col-span-2 rounded-lg border border-slate-200 bg-white p-3"><ProgressBar tickets={tickets} mode={mode} setMode={setMode} /></div>
        <button onClick={() => setTab("Risk")} className="rounded-lg border border-slate-200 bg-white p-3 text-left hover:bg-slate-50">
          <div className="text-2xl font-semibold text-red-600">{openRisks.length}</div><div className="text-xs text-slate-500">open risks</div>
        </button>
        <button onClick={() => setTab("Decision")} className="rounded-lg border border-slate-200 bg-white p-3 text-left hover:bg-slate-50">
          <div className="text-2xl font-semibold text-sky-600">{proposed.length}</div><div className="text-xs text-slate-500">decisions proposed, not decided</div>
        </button>
      </div>

      <div className="flex gap-6">
        <nav className="w-40 shrink-0 space-y-0.5">
          {(["Update", "Tickets", "Risk", "Decision", "Learning"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-sm ${tab === t ? "bg-slate-800 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
              <span>{t === "Tickets" ? "▣ Tickets" : `${kindIcon[t]} ${plural[t]}`}</span>
              <span className="text-xs opacity-60">{t === "Tickets" ? tickets.length : notes.filter((n) => n.kind === t).length}</span>
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          {tab === "Tickets" ? <TicketTree tickets={tickets} /> : tab === "Update" ? (
            <ol className="relative space-y-4 border-l-2 border-slate-200 pl-5">
              {notes.filter((n) => n.kind === "Update").sort((a, b) => b.id - a.id).map((n) => (
                <li key={n.id} className="relative"><span className="absolute top-3 -left-[27px] h-3 w-3 rounded-full bg-slate-400 ring-4 ring-slate-50" /><NoteCard n={n} /></li>
              ))}
            </ol>
          ) : <NotesPanel kind={tab} notes={notes} add={add} />}
        </div>
      </div>
    </div>
  );
}

export const variants = [
  { key: "A", name: "Atlassian-faithful", C: VariantA },
  { key: "B", name: "Split: tickets + notes feed", C: VariantB },
  { key: "C", name: "Status report first", C: VariantC },
];
