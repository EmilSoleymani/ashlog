// PROTOTYPE (#14) Variant C: typed QUERY BAR + OUTLINER tree (Epic > issue > sub-issue).
// Everything is edited INLINE: click a title, Enter makes a sibling, Tab / Shift+Tab sets parent,
// cells are dropdowns, blockers are chips in their own column.
import { Fragment, useState } from 'react'
import { ClaimTag, IssuePicker, TypeBadge, statusColor } from './bits'
import {
  type Filters,
  type Issue,
  STATUSES,
  TYPES,
  type TicketType,
  addBlocker,
  applyFilters,
  byKey,
  children,
  create,
  depth,
  emptyFilters,
  isBlocked,
  isClosed,
  removeBlocker,
  setParent,
  update,
  useStore,
} from './store'

export const nameC = 'Query bar + inline outliner'

const slug = (s: string) => s.toLowerCase().replace(/\s+/g, '-')
function parseQuery(q: string, issues: Issue[]): Filters {
  const f: Filters = { types: [], statuses: [], epics: [], text: '' }
  const text: string[] = []
  for (const tok of q.trim().split(/\s+/).filter(Boolean)) {
    const m = tok.match(/^(type|status|epic|is):(.+)$/i)
    if (!m) {
      text.push(tok)
      continue
    }
    const vals = m[2].split(',').map((v) => v.toLowerCase())
    const k = m[1].toLowerCase()
    if (k === 'type') f.types.push(...TYPES.filter((t) => vals.includes(t.toLowerCase())))
    if (k === 'status') f.statuses.push(...STATUSES.filter((s) => vals.includes(slug(s)) || (vals.includes('open') && s !== 'Done' && s !== 'Canceled')))
    if (k === 'epic')
      f.epics.push(
        ...vals.flatMap((v) => (v === 'none' ? ['__none'] : issues.filter((i) => i.type === 'Epic' && (i.key.toLowerCase() === v || slug(i.title).includes(v))).map((i) => i.key))),
      )
  }
  f.text = text.join(' ')
  return f
}

const views: [string, string][] = [
  ['All', ''],
  ['Open bugs', 'type:bug status:open'],
  ['In flight', 'status:in-progress,in-review'],
  ['Agent pickup epic', 'epic:ASH-2'],
  ['No epic', 'epic:none'],
]

type Draft = { after: string | null; parent: string | null; title: string; type: TicketType }

export function VariantC() {
  const { issues } = useStore()
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errs, setErrs] = useState<Record<string, string>>({})
  const [picker, setPicker] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(true)
  const f = parseQuery(q, issues)
  const filtering = !!(f.types.length || f.statuses.length || f.epics.length || f.text)
  const matched = new Set(applyFilters(issues, f).filter((i) => showClosed || !isClosed(i)).map((i) => i.key))
  // keep ancestors of matches so the tree still reads; they render dimmed
  const visible = new Set<string>()
  for (const k of matched) {
    let cur = byKey(issues, k)
    while (cur) (visible.add(cur.key), (cur = byKey(issues, cur.parent)))
  }
  const err = (k: string, m: string | null) => setErrs((e) => ({ ...e, [k]: m ?? '' }))

  const rows: Issue[] = []
  const walk = (parent: string | null) => {
    for (const c of children(issues, parent)) {
      if (!visible.has(c.key)) continue
      rows.push(c)
      if (!collapsed.includes(c.key)) walk(c.key)
    }
  }
  walk(null)

  // a sibling draft goes below the row's whole visible subtree
  const lastVisible = (k: string): string => {
    const idx = rows.findIndex((r) => r.key === k)
    let j = idx
    while (j + 1 < rows.length && depth(issues, rows[j + 1]) > depth(issues, rows[idx])) j++
    return rows[j]?.key ?? k
  }
  const anchor = draft?.after ? lastVisible(draft.after) : null

  const prevSibling = (i: Issue) => {
    const sibs = children(issues, i.parent).filter((s) => visible.has(s.key))
    const idx = sibs.findIndex((s) => s.key === i.key)
    return idx > 0 ? sibs[idx - 1] : null
  }

  const commitDraft = (d: Draft, again: boolean) => {
    if (!d.title.trim()) return setDraft(null)
    const after = byKey(issues, d.after)
    // rank just below the row it was typed after
    const made = create(d.title.trim(), { type: d.type, parent: d.parent, status: 'Todo', ...(after && after.parent === d.parent ? { rank: after.rank - 0.001 } : {}) })
    setDraft(again ? { after: made.key, parent: d.parent, title: '', type: d.type } : null)
  }

  const draftDepth = (d: Draft) => (d.parent ? depth(issues, byKey(issues, d.parent)!) + 1 : 0)

  const DraftRow = ({ d }: { d: Draft }) => (
    <tr className="bg-sky-500/5">
      <td />
      <td className="py-1" style={{ paddingLeft: 12 + draftDepth(d) * 24 }}>
        <div className="flex items-center gap-2">
          <TypeBadge t={d.type} short />
          <input
            autoFocus
            defaultValue={d.title}
            placeholder={d.parent ? `New item under ${d.parent}… (Tab indent, Shift+Tab outdent)` : 'New top-level item…'}
            onKeyDown={(e) => {
              const v = (e.target as HTMLInputElement).value
              if (e.key === 'Enter') commitDraft({ ...d, title: v }, true)
              if (e.key === 'Escape') setDraft(null)
              if (e.key === 'Tab') {
                e.preventDefault()
                if (e.shiftKey) {
                  const p = byKey(issues, d.parent)
                  setDraft({ ...d, title: v, parent: p?.parent ?? null, type: p && !p.parent ? (p.type === 'Epic' ? 'Story' : 'Task') : d.type })
                } else if (d.after && draftDepth(d) < 2) {
                  // indent under the row above, if it's at our level
                  const above = byKey(issues, d.after)!
                  if (above.parent === d.parent) setDraft({ ...d, title: v, parent: above.key, type: above.type === 'Epic' ? 'Story' : 'Task' })
                }
              }
            }}
            onBlur={(e) => commitDraft({ ...d, title: e.target.value }, false)}
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-zinc-500"
          />
        </div>
      </td>
      <td colSpan={4} className="text-xs text-zinc-500">
        Enter: save + next · Esc: cancel
      </td>
    </tr>
  )

  return (
    <div className="mx-auto max-w-6xl px-6 py-6 pb-28">
      <div className="mb-1 flex items-center gap-3">
        <h1 className="text-lg font-bold">ASH · Issues</h1>
        <span className="text-xs text-zinc-500">
          {matched.size} match{matched.size === 1 ? '' : 'es'}
        </span>
      </div>
      <div className="relative">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="type:bug,task  status:todo,in-progress,open  epic:ASH-2  free text…"
          className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 font-mono text-sm outline-none focus:border-fuchsia-500"
        />
      </div>
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-2 text-xs">
        {views.map(([label, query]) => (
          <button key={label} onClick={() => setQ(query)} className={`rounded px-2 py-1 ${q === query ? 'bg-fuchsia-500/20 text-fuchsia-200' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}>
            {label}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1 text-zinc-400">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> show closed
        </label>
        <span className="text-zinc-600">
          parsed → type[{f.types.join(',')}] status[{f.statuses.join(',')}] epic[{f.epics.join(',')}] text[{f.text}]
        </span>
      </div>

      <table className="w-full text-sm">
        <thead className="text-left text-[11px] uppercase tracking-wider text-zinc-500">
          <tr className="border-b border-zinc-800">
            <th className="w-6" />
            <th className="py-2 pl-3 font-medium">Title</th>
            <th className="w-24 font-medium">Type</th>
            <th className="w-32 font-medium">Status</th>
            <th className="w-56 font-medium">Blocked by</th>
            <th className="w-32 font-medium">Claim</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => {
            const d = depth(issues, i)
            const kids = children(issues, i.key)
            const dim = filtering && !matched.has(i.key)
            const blocked = isBlocked(issues, i)
            return (
              <Fragment key={i.key}>
                <tr className={`group border-b border-zinc-900 hover:bg-zinc-900/70 ${dim ? 'opacity-40' : ''}`}>
                  <td className="text-center text-zinc-600">
                    <button onClick={() => setDraft({ after: i.key, parent: i.parent, title: '', type: i.type })} title="Add sibling below" className="opacity-0 hover:text-white group-hover:opacity-100">
                      +
                    </button>
                  </td>
                  <td className="py-1.5" style={{ paddingLeft: 12 + d * 24 }}>
                    <div className="flex items-center gap-2">
                      <button onClick={() => setCollapsed((c) => (c.includes(i.key) ? c.filter((x) => x !== i.key) : [...c, i.key]))} className={`w-3 text-zinc-500 ${kids.length ? '' : 'invisible'}`}>
                        {collapsed.includes(i.key) ? '▸' : '▾'}
                      </button>
                      <span className="w-12 shrink-0 text-xs text-zinc-500">{i.key}</span>
                      {editing === i.key ? (
                        <input
                          autoFocus
                          defaultValue={i.title}
                          onKeyDown={(e) => {
                            const v = (e.target as HTMLInputElement).value
                            if (e.key === 'Enter') {
                              update(i.key, { title: v }, 'title edited')
                              setEditing(null)
                              setDraft({ after: i.key, parent: i.parent, title: '', type: i.type === 'Epic' ? 'Epic' : i.type })
                            }
                            if (e.key === 'Escape') setEditing(null)
                            if (e.key === 'Tab') {
                              e.preventDefault()
                              if (e.shiftKey) err(i.key, setParent(i.key, byKey(issues, i.parent)?.parent ?? null))
                              else {
                                const ps = prevSibling(i)
                                err(i.key, ps ? setParent(i.key, ps.key) : 'Nothing above at this level to indent under')
                              }
                            }
                          }}
                          onBlur={(e) => (e.target.value !== i.title && update(i.key, { title: e.target.value }, 'title edited'), setEditing(null))}
                          className="flex-1 rounded bg-zinc-800 px-1 outline-none ring-1 ring-fuchsia-500"
                        />
                      ) : (
                        <span onClick={() => setEditing(i.key)} className={`cursor-text truncate ${i.type === 'Epic' ? 'font-semibold text-violet-200' : ''} ${i.status === 'Canceled' ? 'text-zinc-500 line-through' : ''}`}>
                          {i.title}
                        </span>
                      )}
                      {blocked && <span className="text-rose-400" title="Blocked">⛔</span>}
                    </div>
                  </td>
                  <td>
                    <select value={i.type} onChange={(e) => err(i.key, update(i.key, { type: e.target.value as TicketType }))} className="cursor-pointer appearance-none bg-transparent text-xs hover:bg-zinc-800">
                      {TYPES.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select value={i.status} onChange={(e) => update(i.key, { status: e.target.value as Issue['status'] })} className={`cursor-pointer appearance-none bg-transparent text-xs hover:bg-zinc-800 ${statusColor[i.status]}`}>
                      {STATUSES.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </td>
                  <td className="relative">
                    <div className="flex flex-wrap items-center gap-1">
                      {i.blockedBy.map((k) => {
                        const b = byKey(issues, k)!
                        return (
                          <span key={k} title={b.title} className={`group/chip inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${isClosed(b) ? 'bg-zinc-800 text-zinc-500 line-through' : 'bg-rose-500/20 text-rose-200'}`}>
                            {k}
                            <button onClick={() => removeBlocker(i.key, k)} className="hidden group-hover/chip:inline">
                              ✕
                            </button>
                          </span>
                        )
                      })}
                      <button onClick={() => setPicker(picker === i.key ? null : i.key)} className="rounded px-1 text-xs text-zinc-600 opacity-0 hover:bg-zinc-800 hover:text-white group-hover:opacity-100">
                        + add
                      </button>
                    </div>
                    {picker === i.key && (
                      <div className="absolute right-0 z-30 mt-1">
                        <IssuePicker autoFocus exclude={[i.key, ...i.blockedBy]} placeholder={`${i.key} is blocked by…`} onClose={() => setPicker(null)} onPick={(k) => (k && err(i.key, addBlocker(i.key, k)), setPicker(null))} />
                      </div>
                    )}
                  </td>
                  <td>
                    <ClaimTag issue={i} />
                  </td>
                </tr>
                {errs[i.key] && (
                  <tr>
                    <td />
                    <td colSpan={5} className="pb-1" style={{ paddingLeft: 12 + d * 24 }}>
                      <span className="rounded bg-rose-950 px-2 py-0.5 text-xs text-rose-200">
                        ⚠ {errs[i.key]}{' '}
                        <button onClick={() => err(i.key, null)} className="ml-1 text-rose-400">
                          ✕
                        </button>
                      </span>
                    </td>
                  </tr>
                )}
                {draft && anchor === i.key && <DraftRow d={draft} />}
              </Fragment>
            )
          })}
          {draft && draft.after === null && <DraftRow d={draft} />}
        </tbody>
      </table>
      <button onClick={() => setDraft({ after: null, parent: null, title: '', type: 'Epic' })} className="mt-3 text-sm text-zinc-500 hover:text-white">
        + New top-level item
      </button>
      <p className="mt-6 text-xs text-zinc-600">Click a title to edit it. Enter = save and start a sibling. Tab / Shift+Tab while editing = move under the item above / move up a level. Hover a row for "+ add" blocker and "+" sibling.</p>
    </div>
  )
}
