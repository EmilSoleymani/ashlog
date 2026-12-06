// PROTOTYPE for #16. Shared widgets for all three variants. Throwaway.
import { useState } from "react";
import type { Actor, Category, Health, Issue, Note, NoteKind, Readiness, RiskLevel } from "./data";
import { emil } from "./data";

export const catColor: Record<Category, string> = {
  Backlog: "bg-slate-300",
  Todo: "bg-slate-400",
  "In progress": "bg-blue-500",
  "In review": "bg-violet-500",
  Done: "bg-emerald-500",
  Canceled: "bg-slate-200",
};
const catText: Record<Category, string> = {
  Backlog: "bg-slate-100 text-slate-600",
  Todo: "bg-slate-200 text-slate-700",
  "In progress": "bg-blue-100 text-blue-800",
  "In review": "bg-violet-100 text-violet-800",
  Done: "bg-emerald-100 text-emerald-800",
  Canceled: "bg-slate-100 text-slate-400 line-through",
};
const readyText: Record<Readiness, string> = {
  "Needs triage": "text-slate-500",
  "Needs info": "text-amber-700",
  "Ready for agent": "text-teal-700",
  "Ready for human": "text-pink-700",
};
export const healthStyle: Record<Health, string> = {
  "On track": "bg-emerald-100 text-emerald-800 ring-emerald-300",
  "At risk": "bg-amber-100 text-amber-800 ring-amber-300",
  "Off track": "bg-red-100 text-red-800 ring-red-300",
};
const typeIcon: Record<string, string> = { Epic: "⚡", Story: "▣", Task: "☐", Bug: "●", Spike: "◆" };
const typeColor: Record<string, string> = { Epic: "text-purple-600", Story: "text-green-600", Task: "text-sky-600", Bug: "text-red-600", Spike: "text-orange-500" };
export const kindIcon: Record<NoteKind, string> = { Update: "📣", Risk: "⚠️", Decision: "⚖️", Learning: "💡" };

export function TypeIcon({ type }: { type: string }) {
  return <span title={type} className={`${typeColor[type]} text-sm`}>{typeIcon[type]}</span>;
}
export function StatusPill({ column, category }: { column: string; category: Category }) {
  return <span title={`Status category: ${category}`} className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${catText[category]}`}>{column}</span>;
}
export function ReadinessText({ r }: { r: Readiness }) {
  return <span className={`text-xs ${readyText[r]}`}>{r}</span>;
}
export function HealthBadge({ h }: { h: Health }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${healthStyle[h]}`}>{h}</span>;
}
export function ActorChip({ a, small }: { a: Actor; small?: boolean }) {
  const sz = small ? "h-5 w-5 text-[10px]" : "h-6 w-6 text-xs";
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <span className={`${sz} inline-flex items-center justify-center rounded-full font-bold text-white ${a.kind === "agent" ? "bg-indigo-500" : "bg-rose-400"}`}>
        {a.kind === "agent" ? "🤖" : a.name[0]}
      </span>
      <span className="text-slate-700">{a.name}</span>
      {a.kind === "agent" && !small && <span className="text-[11px] text-slate-400">{a.harness} · <a className="underline" href={a.session}>session</a></span>}
    </span>
  );
}

export function Md({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed text-slate-700">
      {text.split(/\n\n+/).map((p, i) => (
        <p key={i} dangerouslySetInnerHTML={{ __html: p.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(ASH-\d+)/g, '<a class="text-blue-600 hover:underline" href="#">$1</a>') }} />
      ))}
    </div>
  );
}

// ---- progress rollup -------------------------------------------------------

export type CountMode = "children" | "all";
export function collect(tickets: Issue[], mode: CountMode): Issue[] {
  if (mode === "children") return tickets;
  return tickets.flatMap((t) => [t, ...(t.children ?? [])]);
}
export function rollup(tickets: Issue[], mode: CountMode) {
  const items = collect(tickets, mode).filter((t) => t.category !== "Canceled");
  const order: Category[] = ["Done", "In review", "In progress", "Todo", "Backlog"];
  const counts = order.map((c) => ({ c, n: items.filter((t) => t.category === c).length }));
  const done = counts[0].n;
  return { counts, total: items.length, done, pct: items.length ? Math.round((done / items.length) * 100) : 0, canceled: collect(tickets, mode).length - items.length };
}

export function ProgressBar({ tickets, mode, setMode, compact }: { tickets: Issue[]; mode: CountMode; setMode: (m: CountMode) => void; compact?: boolean }) {
  const r = rollup(tickets, mode);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs text-slate-600">
        <span><strong className="text-slate-900">{r.pct}% done</strong> · {r.done} of {r.total} {mode === "children" ? "issues" : "issues and sub-issues"}{r.canceled ? ` · ${r.canceled} canceled not counted` : ""}</span>
        <CountToggle mode={mode} setMode={setMode} />
      </div>
      <div className={`flex w-full overflow-hidden rounded-full bg-slate-100 ${compact ? "h-1.5" : "h-2.5"}`}>
        {r.counts.map(({ c, n }) => n > 0 && <div key={c} title={`${c}: ${n}`} className={catColor[c]} style={{ width: `${(n / r.total) * 100}%` }} />)}
      </div>
      {!compact && (
        <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-500">
          {r.counts.map(({ c, n }) => <span key={c} className="inline-flex items-center gap-1"><span className={`h-2 w-2 rounded-full ${catColor[c]}`} />{c} {n}</span>)}
        </div>
      )}
    </div>
  );
}
export function CountToggle({ mode, setMode }: { mode: CountMode; setMode: (m: CountMode) => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded border border-dashed border-orange-300 bg-orange-50 px-1 text-[10px] text-orange-700" title="Prototype question: what does the bar count?">
      ❓ count
      {(["children", "all"] as CountMode[]).map((m) => (
        <button key={m} onClick={() => setMode(m)} className={`rounded px-1 ${mode === m ? "bg-orange-200 font-bold" : ""}`}>{m === "children" ? "issues" : "+ sub-issues"}</button>
      ))}
    </span>
  );
}

// ---- ticket tree -----------------------------------------------------------

function SubProgress({ kids }: { kids: Issue[] }) {
  const live = kids.filter((k) => k.category !== "Canceled");
  const done = live.filter((k) => k.category === "Done").length;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
      <span className="flex h-1.5 w-10 overflow-hidden rounded bg-slate-200">
        <span className="bg-emerald-500" style={{ width: `${(done / live.length) * 100}%` }} />
      </span>
      {done}/{live.length}
    </span>
  );
}

function Row({ t, depth, open, toggle, dense }: { t: Issue; depth: number; open: boolean; toggle?: () => void; dense?: boolean }) {
  return (
    <div className={`group flex items-center gap-2 border-b border-slate-100 px-2 ${dense ? "py-1" : "py-1.5"} hover:bg-slate-50 ${t.category === "Canceled" ? "opacity-50" : ""}`}>
      <span style={{ width: depth * 20 }} />
      {toggle ? (
        <button onClick={toggle} className="w-4 text-xs text-slate-400">{open ? "▾" : "▸"}</button>
      ) : <span className="w-4" />}
      <TypeIcon type={t.type} />
      <a href="#" className="w-16 shrink-0 font-mono text-xs text-slate-500 hover:underline">{t.key}</a>
      <span className="min-w-0 flex-1 truncate text-sm text-slate-800">{t.title}</span>
      {t.blockedBy && <span title={`Blocked by ${t.blockedBy.join(", ")}`} className="rounded bg-red-50 px-1 text-[11px] text-red-700">⛔ blocked</span>}
      {t.needsRework && <span className="rounded bg-orange-50 px-1 text-[11px] text-orange-700">↺ rework</span>}
      {t.prs?.map((p) => <a key={p} href="#" className="text-[11px] text-slate-500 hover:underline">PR #{p}</a>)}
      {t.children && <SubProgress kids={t.children} />}
      {!dense && <span className="w-28 text-right"><ReadinessText r={t.readiness} /></span>}
      <span className="w-28 text-right">{t.claim ? <ActorChip a={t.claim} small /> : <span className="text-xs text-slate-300">unclaimed</span>}</span>
      <span className="w-24 text-right"><StatusPill column={t.column} category={t.category} /></span>
    </div>
  );
}

export function TicketTree({ tickets, dense }: { tickets: Issue[]; dense?: boolean }) {
  const [open, setOpen] = useState<Record<string, boolean>>({ "ASH-14": true });
  const [hideClosed, setHideClosed] = useState(false);
  const shown = hideClosed ? tickets.filter((t) => t.category !== "Done" && t.category !== "Canceled") : tickets;
  return (
    <div>
      <div className="mb-2 flex items-center gap-3 text-xs text-slate-600">
        <label className="inline-flex items-center gap-1"><input type="checkbox" checked={hideClosed} onChange={(e) => setHideClosed(e.target.checked)} /> Hide closed</label>
        <button onClick={() => setOpen(Object.fromEntries(tickets.map((t) => [t.key, true])))} className="hover:underline">Expand all</button>
        <button onClick={() => setOpen({})} className="hover:underline">Collapse all</button>
        <span className="flex-1" />
        <button className="rounded bg-slate-100 px-2 py-1 font-medium hover:bg-slate-200">+ Add child issue</button>
      </div>
      <div className="rounded border border-slate-200 bg-white">
        {shown.map((t) => (
          <div key={t.key}>
            <Row t={t} depth={0} dense={dense} open={!!open[t.key]} toggle={t.children ? () => setOpen({ ...open, [t.key]: !open[t.key] }) : undefined} />
            {open[t.key] && t.children?.map((c) => <Row key={c.key} t={c} depth={1} dense={dense} open={false} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- notes -----------------------------------------------------------------

const levelColor: Record<RiskLevel, string> = { Low: "text-slate-600", Medium: "text-amber-700", High: "text-red-700 font-semibold" };

export function NoteCard({ n, showKind }: { n: Note; showKind?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        {showKind && <span className="rounded bg-slate-100 px-1.5 text-xs">{kindIcon[n.kind]} {n.kind}</span>}
        {n.kind === "Update" && <HealthBadge h={n.health} />}
        {n.kind === "Risk" && <span className="rounded bg-slate-100 px-1.5 text-xs">{n.state}</span>}
        {n.kind === "Decision" && <span className={`rounded px-1.5 text-xs ${n.state === "Decided" ? "bg-emerald-100 text-emerald-800" : n.state === "Proposed" ? "bg-sky-100 text-sky-800" : "bg-slate-100 text-slate-500 line-through"}`}>{n.state}</span>}
        {"title" in n && <span className="font-semibold text-slate-900">{n.title}</span>}
        <span className="flex-1" />
        <ActorChip a={n.author} small />
        <span className="text-xs text-slate-400">{n.date}</span>
      </div>
      {n.kind === "Update" && <Md text={n.body} />}
      {n.kind === "Learning" && <Md text={n.body} />}
      {n.kind === "Risk" && (
        <div className="space-y-1 text-sm">
          <Md text={n.body} />
          <div className="flex gap-4 text-xs">
            <span>Likelihood <span className={levelColor[n.likelihood]}>{n.likelihood}</span></span>
            <span>Impact <span className={levelColor[n.impact]}>{n.impact}</span></span>
          </div>
          <div className="text-sm"><span className="text-xs font-semibold uppercase text-slate-500">Mitigation </span>{n.mitigation}</div>
        </div>
      )}
      {n.kind === "Decision" && (
        <div className="space-y-1 text-sm text-slate-700">
          <div><span className="text-xs font-semibold uppercase text-slate-500">Decision </span>{n.decision}</div>
          <div><span className="text-xs font-semibold uppercase text-slate-500">Why </span>{n.why}</div>
          {n.alternatives && <div><span className="text-xs font-semibold uppercase text-slate-500">Rejected </span>{n.alternatives}</div>}
        </div>
      )}
      {n.issues.length > 0 && (
        <div className="mt-2 flex gap-1">{n.issues.map((k) => <a key={k} href="#" className="rounded bg-slate-100 px-1.5 font-mono text-[11px] text-blue-700">{k}</a>)}</div>
      )}
    </div>
  );
}

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
export const LIMIT = 250;

export function WordMeter({ n }: { n: number }) {
  const over = n > LIMIT;
  const near = n > LIMIT * 0.85;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded bg-slate-200">
        <div className={over ? "bg-red-500" : near ? "bg-amber-500" : "bg-emerald-500"} style={{ width: `${Math.min(100, (n / LIMIT) * 100)}%`, height: "100%" }} />
      </div>
      <span className={`text-xs tabular-nums ${over ? "font-bold text-red-600" : near ? "text-amber-700" : "text-slate-500"}`}>
        {n} / {LIMIT} words{over ? ` · ${n - LIMIT} over` : ""}
      </span>
    </div>
  );
}

export function UpdateComposer({ onPost, onCancel, autoFocus }: { onPost: (n: Note) => void; onCancel?: () => void; autoFocus?: boolean }) {
  const [body, setBody] = useState("");
  const [health, setHealth] = useState<Health | null>(null);
  const n = wordCount(body);
  const ok = n > 0 && n <= LIMIT && health;
  return (
    <div className="rounded-lg border border-slate-300 bg-white p-3 shadow-sm">
      <div className="mb-2 flex items-center gap-2 text-sm">
        <span className="font-medium text-slate-700">Health</span>
        {(["On track", "At risk", "Off track"] as Health[]).map((h) => (
          <button key={h} onClick={() => setHealth(h)} className={`rounded-full px-2 py-0.5 text-xs ring-1 ${health === h ? healthStyle[h] + " font-semibold" : "text-slate-500 ring-slate-200"}`}>{h}</button>
        ))}
        {!health && <span className="text-xs text-slate-400">pick one</span>}
      </div>
      <textarea autoFocus={autoFocus} value={body} onChange={(e) => setBody(e.target.value)} rows={5}
        placeholder="What moved since the last update, what's next, what's in the way. Markdown. Mention issues like ASH-14."
        className={`w-full rounded border p-2 text-sm outline-none focus:ring-2 ${n > LIMIT ? "border-red-400 ring-red-200" : "border-slate-200 ring-blue-200"}`} />
      <div className="mt-2 flex items-center gap-2">
        <WordMeter n={n} />
        <button onClick={() => setBody(Array.from({ length: 240 }, (_, i) => ["claim", "run", "heartbeat", "test", "fixed", "next"][i % 6]).join(" "))} className="text-[10px] text-orange-600 underline" title="Prototype helper">fill 240 words</button>
        <span className="flex-1" />
        {onCancel && <button onClick={onCancel} className="px-2 text-sm text-slate-500">Cancel</button>}
        <button disabled={!ok} onClick={() => { onPost({ id: Date.now(), kind: "Update", author: emil, date: "Today", health: health!, body, issues: [...new Set(body.match(/ASH-\d+/g) ?? [])] }); setBody(""); setHealth(null); }}
          className="rounded bg-blue-600 px-3 py-1 text-sm font-medium text-white disabled:bg-slate-300">Post update</button>
      </div>
    </div>
  );
}

const field = "w-full rounded border border-slate-200 p-1.5 text-sm";
export function NoteForm({ kind, onSave, onCancel }: { kind: Exclude<NoteKind, "Update">; onSave: (n: Note) => void; onCancel: () => void }) {
  const [f, setF] = useState<Record<string, string>>({ likelihood: "Medium", impact: "Medium", state: kind === "Risk" ? "Open" : "Decided" });
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const base = { id: Date.now(), author: emil, date: "Today", issues: (f.issues ?? "").split(/[ ,]+/).filter(Boolean) };
  const save = () => {
    if (!f.title) return;
    if (kind === "Risk") onSave({ ...base, kind, title: f.title, body: f.body ?? "", likelihood: f.likelihood as RiskLevel, impact: f.impact as RiskLevel, mitigation: f.mitigation ?? "", state: f.state as never });
    if (kind === "Decision") onSave({ ...base, kind, title: f.title, decision: f.decision ?? "", why: f.why ?? "", alternatives: f.alternatives ?? "", state: f.state as never });
    if (kind === "Learning") onSave({ ...base, kind, title: f.title, body: f.body ?? "" });
  };
  return (
    <div className="space-y-2 rounded-lg border border-slate-300 bg-white p-3 shadow-sm">
      <input autoFocus placeholder={`${kind} title`} className={field + " font-semibold"} onChange={set("title")} />
      {kind === "Decision" && <>
        <input placeholder="What did we decide?" className={field} onChange={set("decision")} />
        <textarea placeholder="Why (Markdown)" rows={2} className={field} onChange={set("why")} />
        <input placeholder="Alternatives rejected (optional)" className={field} onChange={set("alternatives")} />
        <select className={field} value={f.state} onChange={set("state")}>{["Proposed", "Decided", "Superseded"].map((s) => <option key={s}>{s}</option>)}</select>
      </>}
      {kind === "Risk" && <>
        <textarea placeholder="What could go wrong" rows={2} className={field} onChange={set("body")} />
        <div className="flex gap-2 text-sm">
          <label className="flex-1">Likelihood <select className={field} value={f.likelihood} onChange={set("likelihood")}>{["Low", "Medium", "High"].map((s) => <option key={s}>{s}</option>)}</select></label>
          <label className="flex-1">Impact <select className={field} value={f.impact} onChange={set("impact")}>{["Low", "Medium", "High"].map((s) => <option key={s}>{s}</option>)}</select></label>
          <label className="flex-1">State <select className={field} value={f.state} onChange={set("state")}>{["Open", "Mitigated", "Accepted", "Closed"].map((s) => <option key={s}>{s}</option>)}</select></label>
        </div>
        <textarea placeholder="How we handle it" rows={2} className={field} onChange={set("mitigation")} />
      </>}
      {kind === "Learning" && <textarea placeholder="What did we learn (Markdown)" rows={3} className={field} onChange={set("body")} />}
      <input placeholder="Related issues (optional), e.g. ASH-14 ASH-35" className={field + " font-mono text-xs"} onChange={set("issues")} />
      <div className="flex justify-end gap-2">
        <button onClick={onCancel} className="px-2 text-sm text-slate-500">Cancel</button>
        <button onClick={save} disabled={!f.title} className="rounded bg-blue-600 px-3 py-1 text-sm font-medium text-white disabled:bg-slate-300">Save {kind.toLowerCase()}</button>
      </div>
    </div>
  );
}

// One tab's body: list of notes of a kind plus its add button / form.
export function NotesPanel({ kind, notes, add, showKind }: { kind: NoteKind; notes: Note[]; add: (n: Note) => void; showKind?: boolean }) {
  const [adding, setAdding] = useState(false);
  const list = notes.filter((n) => n.kind === kind).sort((a, b) => b.id - a.id);
  const done = (n: Note) => { add(n); setAdding(false); };
  return (
    <div className="space-y-3">
      {adding ? (
        kind === "Update" ? <UpdateComposer autoFocus onPost={done} onCancel={() => setAdding(false)} /> : <NoteForm kind={kind} onSave={done} onCancel={() => setAdding(false)} />
      ) : (
        <button onClick={() => setAdding(true)} className="rounded border border-dashed border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-white">+ Add {kind.toLowerCase()}</button>
      )}
      {kind === "Risk" && list.length > 0 && <RiskMatrix risks={list} />}
      {list.map((n) => <NoteCard key={n.id} n={n} showKind={showKind} />)}
      {list.length === 0 && <p className="text-sm text-slate-400">No {kind.toLowerCase()}s yet.</p>}
    </div>
  );
}

function RiskMatrix({ risks }: { risks: Note[] }) {
  const levels: RiskLevel[] = ["High", "Medium", "Low"];
  const open = risks.filter((r) => r.kind === "Risk" && (r.state === "Open")) as Extract<Note, { kind: "Risk" }>[];
  return (
    <div className="inline-block rounded border border-dashed border-orange-300 bg-orange-50/50 p-2 text-[10px] text-slate-500" title="Prototype question: is a matrix worth it?">
      <div className="mb-1 text-orange-700">❓ open risks by likelihood × impact</div>
      <div className="grid grid-cols-[auto_repeat(3,2.5rem)] gap-0.5">
        <span />{["Low", "Med", "High"].map((l) => <span key={l} className="text-center">{l}</span>)}
        {levels.map((li) => [
          <span key={li} className="pr-1 text-right">{li}</span>,
          ...(["Low", "Medium", "High"] as RiskLevel[]).map((im) => {
            const n = open.filter((r) => r.likelihood === li && r.impact === im).length;
            return <span key={li + im} className={`h-6 rounded text-center leading-6 ${n ? "bg-red-400 font-bold text-white" : "bg-white"}`}>{n || ""}</span>;
          }),
        ])}
      </div>
    </div>
  );
}
