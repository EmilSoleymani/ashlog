// PROTOTYPE (#14) Variant A: filter chips on top, list grouped by epic, quick-create row,
// editing in a right-hand SIDE PANEL that keeps the list visible.
import { useState } from 'react'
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
  byKey,
  children,
  create,
  emptyFilters,
  epicOf,
  removeBlocker,
  setParent,
  update,
  useStore,
} from './store'

export const nameA = 'Side panel'

function Chip<T extends string>({
  label,
  options,
  value,
  onChange,
  render,
}: {
  label: string
  options: T[]
  value: T[]
  onChange: (v: T[]) => void
  render?: (o: T) => string
}) {
  const [open, setOpen] = useState(false)
  const active = value.length > 0
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        className={`rounded-full border px-3 py-1 text-sm ${active ? 'border-sky-500 bg-sky-500/15 text-sky-200' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'}`}
      >
        {label}
        {active ? `: ${value.length === 1 ? (render?.(value[0]) ?? value[0]) : `${value.length} selected`}` : ''} ▾
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute z-20 mt-1 w-60 rounded-lg border border-zinc-700 bg-zinc-900 py-1 shadow-xl">
            {options.map((o) => (
              <label key={o} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-zinc-800">
                <input type="checkbox" checked={value.includes(o)} onChange={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])} />
                {render?.(o) ?? o}
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export function VariantA() {
  const { issues } = useStore()
  const [f, setF] = useState<Filters>(emptyFilters)
  const [sel, setSel] = useState<string | null>('ASH-8')
  const [newTitle, setNewTitle] = useState('')
  const [newType, setNewType] = useState<TicketType>('Task')
  const epics = issues.filter((i) => i.type === 'Epic')
  const shown = applyFilters(issues, f)
  const groups = [...epics.map((e) => e.key), '__none']
  const epicName = (k: string) => (k === '__none' ? 'No epic' : `${k} ${byKey(issues, k)?.title}`)

  const quickCreate = () => {
    if (!newTitle.trim()) return
    const parent = f.epics.length === 1 && f.epics[0] !== '__none' ? f.epics[0] : null
    const i = create(newTitle.trim(), { type: newType, parent: newType === 'Epic' ? null : parent, status: f.statuses.length === 1 ? f.statuses[0] : 'Todo' })
    setNewTitle('')
    setSel(i.key)
  }

  return (
    <div className="flex h-screen">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-zinc-800 px-6 py-3">
          <span className="font-bold">ASH</span>
          <span className="text-zinc-500">/</span>
          <span>Issues</span>
          <span className="ml-auto text-xs text-zinc-500">{shown.length} of {issues.length}</span>
        </header>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-6 py-2">
          <input
            value={f.text}
            onChange={(e) => setF({ ...f, text: e.target.value })}
            placeholder="Search key or title…"
            className="w-56 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1 text-sm outline-none focus:border-sky-500"
          />
          <Chip label="Type" options={TYPES} value={f.types} onChange={(types) => setF({ ...f, types })} />
          <Chip label="Status" options={STATUSES} value={f.statuses} onChange={(statuses) => setF({ ...f, statuses })} />
          <Chip label="Epic" options={groups} value={f.epics} onChange={(e) => setF({ ...f, epics: e })} render={epicName} />
          {(f.types.length || f.statuses.length || f.epics.length || f.text) && (
            <button onClick={() => setF(emptyFilters)} className="text-sm text-zinc-400 hover:text-white">
              Clear
            </button>
          )}
        </div>

        <div className="flex-1 overflow-auto pb-24">
          {/* quick create */}
          <div className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-900/50 px-6 py-2">
            <select value={newType} onChange={(e) => setNewType(e.target.value as TicketType)} className="rounded bg-zinc-800 px-1 py-1 text-xs">
              {TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && quickCreate()}
              placeholder={`+ New issue… Enter to create${f.epics.length === 1 && f.epics[0] !== '__none' ? ` in ${f.epics[0]}` : ''}`}
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-zinc-500"
            />
          </div>

          {groups.map((g) => {
            const rows = shown
              .filter((i) => (epicOf(issues, i)?.key ?? '__none') === g && i.key !== g)
              .sort((a, b) => b.rank - a.rank)
            const epicRow = shown.find((i) => i.key === g)
            if (!rows.length && !epicRow) return null
            return (
              <section key={g}>
                <div
                  onClick={() => g !== '__none' && setSel(g)}
                  className="sticky top-0 flex cursor-pointer items-center gap-2 border-b border-zinc-800 bg-zinc-950/95 px-6 py-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400 backdrop-blur"
                >
                  {g !== '__none' && <TypeBadge t="Epic" short />} {epicName(g)} <span className="font-normal text-zinc-600">{rows.length}</span>
                </div>
                {rows.map((i) => (
                  <Row key={i.key} i={i} issues={issues} selected={sel === i.key} onClick={() => setSel(i.key)} />
                ))}
              </section>
            )
          })}
        </div>
      </div>
      {sel && byKey(issues, sel) && <Panel issue={byKey(issues, sel)!} onClose={() => setSel(null)} onOpen={setSel} />}
    </div>
  )
}

function Row({ i, issues, selected, onClick }: { i: Issue; issues: Issue[]; selected: boolean; onClick: () => void }) {
  const parent = byKey(issues, i.parent)
  return (
    <div
      onClick={onClick}
      className={`flex cursor-pointer items-center gap-3 border-b border-zinc-900 px-6 py-2 text-sm ${selected ? 'bg-sky-500/10' : 'hover:bg-zinc-900'}`}
    >
      <TypeBadge t={i.type} short />
      <span className="w-14 text-zinc-500">{i.key}</span>
      {parent && parent.type !== 'Epic' && <span className="text-xs text-zinc-600">{parent.key} ›</span>}
      <span className={`truncate ${i.status === 'Canceled' ? 'text-zinc-500 line-through' : ''}`}>{i.title}</span>
      <BlockedTag issue={i} />
      <span className="ml-auto flex items-center gap-3">
        <ClaimTag issue={i} />
        <span className={`w-24 text-xs ${statusColor[i.status]}`}>
          {statusDot[i.status]} {i.status}
        </span>
      </span>
    </div>
  )
}

function Panel({ issue, onClose, onOpen }: { issue: Issue; onClose: () => void; onOpen: (k: string) => void }) {
  const { issues } = useStore()
  const [picker, setPicker] = useState<null | 'parent' | 'blocker'>(null)
  const [err, setErr] = useState<string | null>(null)
  const [sub, setSub] = useState('')
  const parent = byKey(issues, issue.parent)
  const kids = children(issues, issue.key)
  const blocks = issues.filter((i) => i.blockedBy.includes(issue.key))
  const field = 'w-full rounded bg-zinc-800 px-2 py-1 text-sm'

  return (
    <aside className="flex w-[440px] shrink-0 flex-col border-l border-zinc-800 bg-zinc-900">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2 text-sm">
        <TypeBadge t={issue.type} />
        <span className="text-zinc-400">{issue.key}</span>
        <BlockedTag issue={issue} />
        <button onClick={onClose} className="ml-auto text-zinc-400 hover:text-white">
          ✕
        </button>
      </div>
      <div className="flex-1 space-y-4 overflow-auto p-4 pb-24">
        <input key={issue.key} defaultValue={issue.title} onBlur={(e) => e.target.value !== issue.title && update(issue.key, { title: e.target.value }, 'title edited')} className="w-full bg-transparent text-lg font-semibold outline-none" />
        <div className="grid grid-cols-[90px_1fr] items-center gap-x-3 gap-y-2 text-sm">
          <span className="text-zinc-500">Type</span>
          <select value={issue.type} onChange={(e) => setErr(update(issue.key, { type: e.target.value as TicketType }))} className={field}>
            {TYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <span className="text-zinc-500">Status</span>
          <select value={issue.status} onChange={(e) => update(issue.key, { status: e.target.value as Issue['status'] })} className={field}>
            {STATUSES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <span className="text-zinc-500">Readiness</span>
          <select value={issue.readiness} onChange={(e) => update(issue.key, { readiness: e.target.value as Issue['readiness'] })} className={field}>
            {READINESS.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <span className="text-zinc-500">Parent</span>
          <div className="relative">
            {issue.type === 'Epic' ? (
              <span className="text-xs text-zinc-500">Epics are always top level</span>
            ) : (
              <button onClick={() => setPicker(picker === 'parent' ? null : 'parent')} className={`${field} text-left hover:bg-zinc-700`}>
                {parent ? (
                  <>
                    <span className="text-zinc-400">{parent.key}</span> {parent.title}
                  </>
                ) : (
                  <span className="text-zinc-500">None (top level) · set…</span>
                )}
              </button>
            )}
            {picker === 'parent' && (
              <div className="absolute right-0 z-30 mt-1">
                <IssuePicker
                  autoFocus
                  allowNone="No parent (top level)"
                  exclude={[issue.key]}
                  filter={(i) => i.type === 'Epic' || !i.parent || byKey(issues, i.parent)?.type === 'Epic'}
                  placeholder="Search epics and issues…"
                  onClose={() => setPicker(null)}
                  onPick={(k) => (setErr(setParent(issue.key, k)), setPicker(null))}
                />
              </div>
            )}
          </div>
          <span className="text-zinc-500">Claim</span>
          <span>{issue.claim ? <ClaimTag issue={issue} /> : <button onClick={() => update(issue.key, { claim: 'Emil' }, 'claimed by Emil')} className="text-xs text-sky-400 hover:underline">Claim issue</button>}</span>
        </div>
        <ErrorNote msg={err} onClose={() => setErr(null)} />

        <div>
          <div className="mb-1 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-zinc-500">
            Blocked by
            <span className="relative normal-case">
              <button onClick={() => setPicker(picker === 'blocker' ? null : 'blocker')} className="text-sky-400 hover:underline">
                + Add blocker
              </button>
              {picker === 'blocker' && (
                <div className="absolute right-0 z-30 mt-1">
                  <IssuePicker autoFocus exclude={[issue.key, ...issue.blockedBy]} placeholder="Which issue must close first?" onClose={() => setPicker(null)} onPick={(k) => (k && setErr(addBlocker(issue.key, k)), setPicker(null))} />
                </div>
              )}
            </span>
          </div>
          {issue.blockedBy.length === 0 && <p className="text-xs text-zinc-600">Nothing</p>}
          {issue.blockedBy.map((k) => {
            const b = byKey(issues, k)!
            return (
              <div key={k} className="group flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-zinc-800">
                <span className={statusColor[b.status]}>{statusDot[b.status]}</span>
                <button onClick={() => onOpen(k)} className="text-zinc-400 hover:underline">{k}</button>
                <span className="truncate">{b.title}</span>
                <button onClick={() => removeBlocker(issue.key, k)} className="ml-auto text-zinc-500 opacity-0 hover:text-rose-400 group-hover:opacity-100">✕</button>
              </div>
            )
          })}
          {blocks.length > 0 && (
            <p className="mt-1 text-xs text-zinc-500">
              Blocks: {blocks.map((b) => (
                <button key={b.key} onClick={() => onOpen(b.key)} className="mr-1 hover:underline">{b.key}</button>
              ))}
            </p>
          )}
        </div>

        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">{issue.type === 'Epic' ? 'Issues in this epic' : 'Sub-issues'}</div>
          {kids.map((c) => (
            <button key={c.key} onClick={() => onOpen(c.key)} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-zinc-800">
              <TypeBadge t={c.type} short /> <span className="text-zinc-400">{c.key}</span> <span className="truncate">{c.title}</span>
              <span className={`ml-auto text-xs ${statusColor[c.status]}`}>{c.status}</span>
            </button>
          ))}
          {parent?.parent && byKey(issues, parent.parent) ? (
            <p className="text-xs text-zinc-600">Sub-issues can't have children (3 levels max)</p>
          ) : (
            <input
              value={sub}
              onChange={(e) => setSub(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && sub.trim()) {
                  create(sub.trim(), { parent: issue.key, type: issue.type === 'Epic' ? 'Story' : 'Task' })
                  setSub('')
                }
              }}
              placeholder={`+ Add ${issue.type === 'Epic' ? 'issue' : 'sub-issue'}… Enter`}
              className="mt-1 w-full rounded bg-transparent px-2 py-1 text-sm outline-none placeholder:text-zinc-600 focus:bg-zinc-800"
            />
          )}
        </div>

        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Description</div>
          <textarea key={issue.key} defaultValue={issue.description} onBlur={(e) => e.target.value !== issue.description && update(issue.key, { description: e.target.value }, 'description edited')} placeholder="Markdown…" rows={5} className="w-full rounded bg-zinc-800 p-2 text-sm outline-none" />
        </div>
      </div>
    </aside>
  )
}
