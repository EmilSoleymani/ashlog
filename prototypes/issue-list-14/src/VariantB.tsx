// PROTOTYPE (#14) Variant B: facet SIDEBAR with counts, flat table, "New issue" form modal
// (press C), editing in a big centered MODAL with breadcrumb parent and a Links section.
import { useEffect, useState } from 'react'
import { BlockedTag, ClaimTag, ErrorNote, IssuePicker, TypeBadge, statusColor, statusDot } from './bits'
import {
  type Filters,
  type Issue,
  READINESS,
  STATUSES,
  TYPES,
  type TicketType,
  addBlocker,
  applyFilters,
  blockerError,
  byKey,
  children,
  create,
  emptyFilters,
  epicOf,
  parentError,
  removeBlocker,
  setParent,
  update,
  useStore,
} from './store'

export const nameB = 'Facet sidebar + modal'

export function VariantB() {
  const { issues } = useStore()
  const [f, setF] = useState<Filters>(emptyFilters)
  const [open, setOpen] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const shown = applyFilters(issues, f).sort((a, b) => b.rank - a.rank)
  const epics = issues.filter((i) => i.type === 'Epic')

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return
      if (e.key.toLowerCase() === 'c' && !open && !creating) (e.preventDefault(), setCreating(true))
      if (open && (e.key === 'j' || e.key === 'k')) {
        const idx = shown.findIndex((i) => i.key === open)
        const n = shown[idx + (e.key === 'j' ? 1 : -1)]
        if (n) setOpen(n.key)
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  // counts are computed with every OTHER facet applied, like most faceted search
  const count = (patch: Partial<Filters>) => applyFilters(issues, { ...f, ...patch }).length
  const toggle = <K extends 'types' | 'statuses' | 'epics'>(k: K, v: Filters[K][number]) => {
    const cur = f[k] as string[]
    setF({ ...f, [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] })
  }

  const Facet = ({ title, k, opts }: { title: string; k: 'types' | 'statuses' | 'epics'; opts: [string, string][] }) => (
    <div className="mb-5">
      <div className="mb-1 flex justify-between px-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
        {title}
        {(f[k] as string[]).length > 0 && (
          <button onClick={() => setF({ ...f, [k]: [] })} className="normal-case text-sky-400">
            reset
          </button>
        )}
      </div>
      {opts.map(([v, label]) => {
        const on = (f[k] as string[]).includes(v)
        const c = count({ [k]: [v] })
        return (
          <button
            key={v}
            onClick={() => toggle(k, v as never)}
            className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm ${on ? 'bg-sky-500/20 text-sky-100' : 'text-zinc-300 hover:bg-zinc-800'} ${c === 0 && !on ? 'opacity-40' : ''}`}
          >
            <span className={`h-3 w-3 rounded-sm border ${on ? 'border-sky-400 bg-sky-400' : 'border-zinc-600'}`} />
            <span className="truncate">{label}</span>
            <span className="ml-auto text-xs text-zinc-500">{c}</span>
          </button>
        )
      })}
    </div>
  )

  return (
    <div className="flex h-screen bg-zinc-950">
      <nav className="w-64 shrink-0 overflow-auto border-r border-zinc-800 bg-zinc-900/60 p-3 pb-24">
        <div className="mb-4 flex items-center gap-2 px-2">
          <span className="rounded bg-orange-500 px-1.5 text-xs font-black text-black">ASH</span>
          <span className="font-semibold">Ashlog board</span>
        </div>
        <button onClick={() => setCreating(true)} className="mb-4 flex w-full items-center justify-between rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium hover:bg-sky-500">
          New issue <kbd className="rounded bg-sky-800 px-1.5 text-xs">C</kbd>
        </button>
        <input value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} placeholder="Filter by text…" className="mb-4 w-full rounded bg-zinc-800 px-2 py-1 text-sm outline-none" />
        <Facet title="Epic" k="epics" opts={[...epics.map((e) => [e.key, e.title] as [string, string]), ['__none', 'No epic']]} />
        <Facet title="Type" k="types" opts={TYPES.map((t) => [t, t])} />
        <Facet title="Status" k="statuses" opts={STATUSES.map((t) => [t, t])} />
      </nav>

      <main className="flex-1 overflow-auto pb-24">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-zinc-950 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr className="border-b border-zinc-800">
              <th className="px-4 py-2 font-medium">Key</th>
              <th className="px-2 font-medium">Type</th>
              <th className="px-2 font-medium">Title</th>
              <th className="px-2 font-medium">Epic</th>
              <th className="px-2 font-medium">Status</th>
              <th className="px-2 font-medium">Readiness</th>
              <th className="px-2 font-medium">Claim</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.key} onClick={() => setOpen(i.key)} className="cursor-pointer border-b border-zinc-900 hover:bg-zinc-900">
                <td className="px-4 py-2 text-zinc-500">{i.key}</td>
                <td className="px-2">
                  <TypeBadge t={i.type} />
                </td>
                <td className="px-2">
                  <span className="mr-2">{i.title}</span>
                  <BlockedTag issue={i} />
                </td>
                <td className="px-2 text-xs text-violet-300">{i.type === 'Epic' ? '' : epicOf(issues, i)?.title}</td>
                <td className={`px-2 text-xs ${statusColor[i.status]}`}>{i.status}</td>
                <td className="px-2 text-xs text-zinc-400">{i.readiness}</td>
                <td className="px-2">
                  <ClaimTag issue={i} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <p className="p-8 text-center text-zinc-500">No issues match these filters.</p>}
      </main>

      {open && byKey(issues, open) && <IssueModal issue={byKey(issues, open)!} onClose={() => setOpen(null)} onOpen={setOpen} />}
      {creating && <CreateModal defaults={f} onClose={() => setCreating(false)} onCreated={(k) => (setCreating(false), setOpen(k))} />}
    </div>
  )
}

function Backdrop({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/70 pt-[6vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {children}
    </div>
  )
}

function CreateModal({ defaults, onClose, onCreated }: { defaults: Filters; onClose: () => void; onCreated: (k: string) => void }) {
  const { issues } = useStore()
  const [title, setTitle] = useState('')
  const [type, setType] = useState<TicketType>(defaults.types[0] ?? 'Task')
  const [parent, setP] = useState<string | null>(defaults.epics[0] && defaults.epics[0] !== '__none' ? defaults.epics[0] : null)
  const [blockers, setBlockers] = useState<string[]>([])
  const [pick, setPick] = useState<null | 'parent' | 'blocker'>(null)
  const [more, setMore] = useState(false)
  const submit = () => {
    if (!title.trim()) return
    const i = create(title.trim(), { type, parent: type === 'Epic' ? null : parent, blockedBy: blockers })
    if (more) setTitle('')
    else onCreated(i.key)
  }
  return (
    <Backdrop onClose={onClose}>
      <div className="w-[560px] rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2 text-xs text-zinc-400">
          <span className="rounded bg-orange-500 px-1 font-black text-black">ASH</span> › New issue
        </div>
        <div className="p-4">
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit()} placeholder="Issue title" className="w-full bg-transparent text-xl font-semibold outline-none placeholder:text-zinc-600" />
          <textarea placeholder="Add description…" rows={3} className="mt-2 w-full resize-none bg-transparent text-sm outline-none placeholder:text-zinc-600" />
          <div className="relative mt-2 flex flex-wrap gap-2 text-xs">
            <select value={type} onChange={(e) => setType(e.target.value as TicketType)} className="rounded-full border border-zinc-700 bg-zinc-800 px-2 py-1">
              {TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            {type !== 'Epic' && (
              <button onClick={() => setPick(pick === 'parent' ? null : 'parent')} className="rounded-full border border-zinc-700 bg-zinc-800 px-3 py-1">
                ↳ {parent ? `${parent} ${byKey(issues, parent)?.title}` : 'Parent'}
              </button>
            )}
            <button onClick={() => setPick(pick === 'blocker' ? null : 'blocker')} className="rounded-full border border-zinc-700 bg-zinc-800 px-3 py-1">
              ⛔ {blockers.length ? `Blocked by ${blockers.join(', ')}` : 'Blocked by'}
            </button>
            {pick && (
              <div className="absolute left-0 top-9 z-50">
                <IssuePicker
                  autoFocus
                  allowNone={pick === 'parent' ? 'No parent' : undefined}
                  exclude={pick === 'blocker' ? blockers : []}
                  filter={pick === 'parent' ? (i) => i.type === 'Epic' || !i.parent || byKey(issues, i.parent)?.type === 'Epic' : undefined}
                  placeholder={pick === 'parent' ? 'Put under…' : 'Must close first…'}
                  onClose={() => setPick(null)}
                  onPick={(k) => {
                    if (pick === 'parent') setP(k)
                    else if (k) setBlockers([...blockers, k])
                    setPick(null)
                  }}
                />
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-zinc-800 px-4 py-2 text-sm">
          <label className="mr-auto flex items-center gap-2 text-xs text-zinc-400">
            <input type="checkbox" checked={more} onChange={(e) => setMore(e.target.checked)} /> Create more
          </label>
          <span className="text-xs text-zinc-500">Ctrl/⌘+Enter</span>
          <button onClick={submit} className="rounded-md bg-sky-600 px-3 py-1 font-medium hover:bg-sky-500">
            Create issue
          </button>
        </div>
      </div>
    </Backdrop>
  )
}

function IssueModal({ issue, onClose, onOpen }: { issue: Issue; onClose: () => void; onOpen: (k: string) => void }) {
  const { issues } = useStore()
  const [pick, setPick] = useState<null | 'parent' | 'blocker'>(null)
  const [err, setErr] = useState<string | null>(null)
  const crumbs: Issue[] = []
  let p = byKey(issues, issue.parent)
  while (p) (crumbs.unshift(p), (p = byKey(issues, p.parent)))
  const kids = children(issues, issue.key)
  const blocks = issues.filter((i) => i.blockedBy.includes(issue.key))
  const sel = 'w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-sm'

  return (
    <Backdrop onClose={onClose}>
      <div className="flex max-h-[86vh] w-[920px] flex-col rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
        <div className="relative flex items-center gap-1 border-b border-zinc-800 px-5 py-2 text-xs text-zinc-400">
          {crumbs.map((c) => (
            <span key={c.key}>
              <button onClick={() => onOpen(c.key)} className="hover:text-white hover:underline">
                {c.key} {c.title}
              </button>{' '}
              ›{' '}
            </span>
          ))}
          <span className="text-zinc-200">{issue.key}</span>
          {issue.type !== 'Epic' && (
            <button onClick={() => setPick(pick === 'parent' ? null : 'parent')} className="ml-2 rounded border border-zinc-700 px-1.5 hover:bg-zinc-800">
              {issue.parent ? 'Change parent' : 'Set parent'}
            </button>
          )}
          {pick === 'parent' && (
            <div className="absolute left-4 top-8 z-50">
              <IssuePicker
                autoFocus
                allowNone="No parent (top level)"
                exclude={[issue.key]}
                filter={(i) => !parentError(issues, issue.key, i.key)}
                placeholder="Only valid parents are listed…"
                onClose={() => setPick(null)}
                onPick={(k) => (setErr(setParent(issue.key, k)), setPick(null))}
              />
            </div>
          )}
          <span className="ml-auto">j / k next · Esc close</span>
          <button onClick={onClose} className="ml-3 text-base hover:text-white">
            ✕
          </button>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex-1 overflow-auto p-6">
            <div className="mb-2 flex items-center gap-2">
              <TypeBadge t={issue.type} /> <BlockedTag issue={issue} />
            </div>
            <input key={issue.key} defaultValue={issue.title} onBlur={(e) => e.target.value !== issue.title && update(issue.key, { title: e.target.value }, 'title edited')} className="w-full bg-transparent text-2xl font-bold outline-none" />
            <textarea key={issue.key + 'd'} defaultValue={issue.description} onBlur={(e) => e.target.value !== issue.description && update(issue.key, { description: e.target.value }, 'description edited')} placeholder="Add a description…" rows={4} className="mt-3 w-full resize-none rounded bg-transparent text-sm outline-none placeholder:text-zinc-600 focus:bg-zinc-800/50" />
            <ErrorNote msg={err} onClose={() => setErr(null)} />

            <h3 className="mb-2 mt-6 text-sm font-semibold">{issue.type === 'Epic' ? 'Child issues' : 'Sub-issues'} <span className="text-zinc-500">{kids.length}</span></h3>
            <div className="rounded-lg border border-zinc-800">
              {kids.map((c) => (
                <button key={c.key} onClick={() => onOpen(c.key)} className="flex w-full items-center gap-2 border-b border-zinc-800 px-3 py-1.5 text-left text-sm last:border-0 hover:bg-zinc-800">
                  <span className={statusColor[c.status]}>{statusDot[c.status]}</span>
                  <span className="text-zinc-500">{c.key}</span> {c.title}
                </button>
              ))}
              {!kids.length && <p className="px-3 py-2 text-xs text-zinc-600">None</p>}
            </div>

            <h3 className="mb-2 mt-6 flex items-center text-sm font-semibold">
              Links
              <span className="relative ml-auto">
                <button onClick={() => setPick(pick === 'blocker' ? null : 'blocker')} className="rounded border border-zinc-700 px-2 py-0.5 text-xs font-normal hover:bg-zinc-800">
                  + Blocked by…
                </button>
                {pick === 'blocker' && (
                  <div className="absolute right-0 z-50 mt-1">
                    <IssuePicker autoFocus exclude={[issue.key]} filter={(i) => !blockerError(issues, issue.key, i.key)} placeholder="Only valid blockers are listed…" onClose={() => setPick(null)} onPick={(k) => (k && setErr(addBlocker(issue.key, k)), setPick(null))} />
                  </div>
                )}
              </span>
            </h3>
            <div className="space-y-3 text-sm">
              <div>
                <div className="mb-1 text-xs text-zinc-500">is blocked by</div>
                {issue.blockedBy.map((k) => {
                  const b = byKey(issues, k)!
                  return (
                    <div key={k} className="flex items-center gap-2 rounded bg-zinc-800/60 px-3 py-1.5">
                      <span className={statusColor[b.status]}>{statusDot[b.status]}</span>
                      <button onClick={() => onOpen(k)} className="text-zinc-400 hover:underline">{k}</button> {b.title}
                      <span className={`ml-auto text-xs ${statusColor[b.status]}`}>{b.status}</span>
                      <button onClick={() => removeBlocker(issue.key, k)} className="text-zinc-500 hover:text-rose-400">✕</button>
                    </div>
                  )
                })}
                {!issue.blockedBy.length && <p className="text-xs text-zinc-600">Nothing</p>}
              </div>
              {blocks.length > 0 && (
                <div>
                  <div className="mb-1 text-xs text-zinc-500">blocks</div>
                  {blocks.map((b) => (
                    <button key={b.key} onClick={() => onOpen(b.key)} className="mb-1 flex w-full items-center gap-2 rounded bg-zinc-800/60 px-3 py-1.5 text-left">
                      <span className="text-zinc-400">{b.key}</span> {b.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <h3 className="mb-2 mt-6 text-sm font-semibold">Activity</h3>
            <p className="text-xs text-zinc-600">(comments and activity would go here)</p>
          </div>
          <aside className="w-64 shrink-0 space-y-3 overflow-auto border-l border-zinc-800 p-4 text-sm">
            {(
              [
                ['Status', 'status', STATUSES],
                ['Type', 'type', TYPES],
                ['Readiness', 'readiness', READINESS],
              ] as const
            ).map(([label, k, opts]) => (
              <label key={k} className="block">
                <span className="mb-1 block text-xs text-zinc-500">{label}</span>
                <select value={issue[k]} onChange={(e) => setErr(update(issue.key, { [k]: e.target.value }))} className={sel}>
                  {opts.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            ))}
            <div>
              <span className="mb-1 block text-xs text-zinc-500">Claim</span>
              {issue.claim ? <ClaimTag issue={issue} /> : <button onClick={() => update(issue.key, { claim: 'Emil' }, 'claimed by Emil')} className="text-sky-400 hover:underline">Claim issue</button>}
            </div>
            <div>
              <span className="mb-1 block text-xs text-zinc-500">Labels</span>
              {issue.labels.map((l) => (
                <span key={l} className="mr-1 rounded bg-zinc-800 px-1.5 py-0.5 text-xs">{l}</span>
              ))}
            </div>
          </aside>
        </div>
      </div>
    </Backdrop>
  )
}
