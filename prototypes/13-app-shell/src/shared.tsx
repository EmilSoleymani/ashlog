// THROWAWAY prototype for #13. Shared state, page bodies and overlays.
// The variants only differ in the shell around these (layout, switcher, nav, create).
import { useEffect, useRef, useState } from 'react'
import { boards, columns, isBlocked, prs, questions, roster, type Board, type Issue } from './data'

export type Page = 'list' | 'board' | 'epics' | 'epic' | 'queue' | 'roster' | 'prs'
export type Overlay = null | 'create' | 'palette' | 'help' | 'switcher'

export const pageLabel: Record<Page, string> = {
  list: 'List', board: 'Board', epics: 'Epics', epic: 'Epic', queue: 'Questions', roster: 'Roster', prs: 'PRs in flight',
}
export const boardPages: Page[] = ['list', 'board', 'epics']
export const crossPages: Page[] = ['queue', 'roster', 'prs']
export const goKeys: Record<string, Page> = { l: 'list', b: 'board', e: 'epics', q: 'queue', r: 'roster', p: 'prs' }

function readHash() {
  const [b, p, e] = location.hash.replace(/^#\/?/, '').split('/')
  return {
    boardKey: boards.some((x) => x.key === b) ? b : 'ASH',
    page: (p && p in pageLabel ? p : 'board') as Page,
    epicKey: e,
  }
}

export function useShell() {
  const init = readHash()
  const [boardKey, setBoardKey] = useState(init.boardKey)
  const [page, setPage] = useState<Page>(init.page)
  const [epicKey, setEpicKey] = useState<string | undefined>(init.epicKey)
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const [toast, setToast] = useState<string>('')
  const [created, setCreated] = useState<Issue[]>([])
  const pendingG = useRef(false)

  const board: Board = boards.find((b) => b.key === boardKey)!
  const issues = [...board.issues, ...created.filter((i) => i.key.startsWith(board.key + '-'))]

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  useEffect(() => {
    try {
      history.replaceState(null, '', `${location.search}#/${boardKey}/${page}${page === 'epic' && epicKey ? '/' + epicKey : ''}`)
    } catch { /* sandboxed preview */ }
  }, [boardKey, page, epicKey])

  const go = (p: Page, epic?: string) => {
    setPage(p)
    setEpicKey(epic)
    setOverlay(null)
  }
  const switchBoard = (k: string) => {
    setBoardKey(k)
    if (page === 'epic') setPage('epics')
    setOverlay(null)
  }
  const flash = (m: string) => {
    setToast(m)
    setTimeout(() => setToast(''), 1800)
  }
  const create = (title: string, type: Issue['type'], bk: string) => {
    const b = boards.find((x) => x.key === bk)!
    const n = 100 + created.filter((i) => i.key.startsWith(bk)).length
    const issue: Issue = { key: `${bk}-${n}`, title: title || 'Untitled issue', type, status: 'Backlog', readiness: 'Needs triage' }
    setCreated((c) => [...c, issue])
    setOverlay(null)
    flash(`Created ${issue.key} on ${b.name}`)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = t.closest('input, textarea, select, [contenteditable]')
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOverlay((o) => (o === 'palette' ? null : 'palette'))
        return
      }
      if (e.key === 'Escape') { setOverlay(null); return }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return
      if (pendingG.current) {
        pendingG.current = false
        const p = goKeys[e.key]
        if (p) { go(p); return }
      }
      if (e.key === 'g') { pendingG.current = true; setTimeout(() => (pendingG.current = false), 1000); return }
      if (e.key === 'c') { e.preventDefault(); setOverlay('create') }
      if (e.key === '?') setOverlay((o) => (o === 'help' ? null : 'help'))
      if (e.key === 's') { e.preventDefault(); setOverlay('switcher') }
      if (/^[1-9]$/.test(e.key) && boards[+e.key - 1]) switchBoard(boards[+e.key - 1].key)
      if (e.key === 't') setDark((d) => !d)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  return { board, boardKey, issues, page, epicKey, overlay, setOverlay, dark, setDark, go, switchBoard, create, toast }
}
export type Shell = ReturnType<typeof useShell>

/* ---------- small bits ---------- */

const typeColor: Record<string, string> = {
  Epic: 'text-violet-600 dark:text-violet-400', Story: 'text-emerald-600 dark:text-emerald-400',
  Task: 'text-sky-600 dark:text-sky-400', Bug: 'text-rose-600 dark:text-rose-400', Spike: 'text-amber-600 dark:text-amber-400',
}
export const TypeDot = ({ t }: { t: string }) => <span className={`text-[11px] font-semibold ${typeColor[t]}`}>{t[0]}</span>
export const BoardBadge = ({ b, size = 'sm' }: { b: Board; size?: 'sm' | 'lg' }) => (
  <span className={`${b.color} inline-flex shrink-0 items-center justify-center rounded-md font-bold text-white ${size === 'lg' ? 'h-10 w-10 text-xs' : 'h-5 w-5 text-[9px]'}`}>
    {b.key.slice(0, size === 'lg' ? 4 : 2)}
  </span>
)
export const Claim = ({ who }: { who?: string }) =>
  who ? (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${who.includes('loop') ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300' : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200'}`}>
      {who.includes('loop') ? '⚙ ' : '● '}{who}
    </span>
  ) : null
export const Kbd = ({ k }: { k: string }) => <kbd>{k}</kbd>
export const muted = 'text-zinc-500 dark:text-zinc-400'
export const surface = 'bg-white dark:bg-zinc-900'
export const line = 'border-zinc-200 dark:border-zinc-800'

/* ---------- page bodies (deliberately rough: #14-#16 design these) ---------- */

export function PageBody({ s }: { s: Shell }) {
  const { board, issues, page } = s
  if (page === 'list')
    return (
      <div className={`divide-y ${line} divide-zinc-200 dark:divide-zinc-800 rounded-lg border ${line} ${surface}`}>
        {issues.filter((i) => i.type !== 'Epic').map((i) => (
          <div key={i.key} className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
            <TypeDot t={i.type} />
            <span className={`w-16 font-mono text-xs ${muted}`}>{i.key}</span>
            <span className="flex-1 truncate">{i.title}</span>
            {isBlocked(board, i) && <span className="text-[10px] font-semibold text-rose-600">BLOCKED</span>}
            <Claim who={i.claim} />
            <span className={`w-20 text-xs ${muted}`}>{i.status}</span>
          </div>
        ))}
      </div>
    )
  if (page === 'board')
    return (
      <div className="grid min-w-[760px] grid-cols-5 gap-3">
        {columns.map((c) => (
          <div key={c} className="rounded-lg bg-zinc-100 p-2 dark:bg-zinc-900/60">
            <div className={`mb-2 px-1 text-xs font-semibold ${muted}`}>{c}</div>
            <div className="space-y-2">
              {issues.filter((i) => i.status === c && i.type !== 'Epic').map((i) => (
                <div key={i.key} className={`rounded-md border ${line} ${surface} p-2 text-sm shadow-sm ${isBlocked(board, i) ? 'border-l-4 border-l-rose-500' : ''}`}>
                  <div className={`mb-1 flex items-center gap-1.5 font-mono text-[11px] ${muted}`}><TypeDot t={i.type} />{i.key}</div>
                  <div className="leading-snug">{i.title}</div>
                  {i.claim && <div className="mt-1.5"><Claim who={i.claim} /></div>}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    )
  if (page === 'epics')
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {issues.filter((i) => i.type === 'Epic').map((e) => {
          const kids = issues.filter((i) => i.epic === e.key)
          const done = kids.filter((i) => i.status === 'Done').length
          return (
            <button key={e.key} onClick={() => s.go('epic', e.key)} className={`rounded-lg border ${line} ${surface} p-4 text-left hover:border-zinc-400`}>
              <div className={`font-mono text-xs ${muted}`}>{e.key}</div>
              <div className="font-medium">{e.title}</div>
              <div className="mt-3 h-1.5 rounded bg-zinc-200 dark:bg-zinc-800"><div className="h-1.5 rounded bg-emerald-500" style={{ width: `${kids.length ? (done / kids.length) * 100 : 0}%` }} /></div>
              <div className={`mt-1 text-xs ${muted}`}>{done}/{kids.length} done</div>
            </button>
          )
        })}
      </div>
    )
  if (page === 'epic') {
    const e = issues.find((i) => i.key === s.epicKey) ?? issues.find((i) => i.type === 'Epic')!
    return (
      <div className={`rounded-lg border ${line} ${surface} p-5`}>
        <div className={`font-mono text-xs ${muted}`}>{e.key} · Epic</div>
        <h2 className="text-xl font-semibold">{e.title}</h2>
        <div className={`mt-3 flex gap-4 border-b ${line} text-sm`}>
          {['Issues', 'Decisions', 'Risks', 'Learnings', 'Updates'].map((t, n) => (
            <span key={t} className={`pb-2 ${n === 0 ? 'border-b-2 border-zinc-900 font-medium dark:border-zinc-100' : muted}`}>{t}</span>
          ))}
        </div>
        <ul className="mt-3 space-y-1 text-sm">
          {issues.filter((i) => i.epic === e.key).map((i) => (
            <li key={i.key} className="flex gap-2"><TypeDot t={i.type} /><span className={`font-mono text-xs ${muted}`}>{i.key}</span>{i.title}<span className={`ml-auto text-xs ${muted}`}>{i.status}</span></li>
          ))}
        </ul>
        <p className={`mt-4 text-xs ${muted}`}>Epic page detail is prototyped in #16. This only shows where it sits in the shell.</p>
      </div>
    )
  }
  if (page === 'queue')
    return (
      <div className="space-y-3">
        {questions.map((q) => (
          <div key={q.issue} className={`rounded-lg border ${line} ${surface} p-4`}>
            <div className={`text-xs ${muted}`}><span className="font-mono">{q.issue}</span> · asked by {q.agent} · {q.waiting} issue{q.waiting > 1 ? 's' : ''} waiting behind it</div>
            <div className="mt-1 font-medium">{q.q}</div>
            <div className="mt-3 flex gap-2 text-xs">
              <span className="rounded-md bg-zinc-900 px-2 py-1 text-white dark:bg-zinc-100 dark:text-zinc-900">Option A (recommended)</span>
              <span className={`rounded-md border ${line} px-2 py-1`}>Option B</span>
            </div>
          </div>
        ))}
      </div>
    )
  if (page === 'roster')
    return (
      <div className={`rounded-lg border ${line} ${surface} text-sm`}>
        {roster.map((r) => (
          <div key={r.name} className={`flex items-center gap-4 border-b ${line} px-4 py-3 last:border-0`}>
            <span className={`h-2 w-2 rounded-full ${r.state === 'Working' ? 'bg-emerald-500' : r.state === 'Stale' ? 'bg-amber-500' : 'bg-zinc-400'}`} />
            <span className="w-32 font-medium">{r.name}</span>
            <span className={`w-24 ${muted}`}>{r.harness}</span>
            <span className="w-20">{r.state}</span>
            <span className="w-20 font-mono text-xs">{r.holds || '—'}</span>
            <span className={`ml-auto text-xs ${muted}`}>beat {r.beat}</span>
          </div>
        ))}
      </div>
    )
  return (
    <div className={`rounded-lg border ${line} ${surface} text-sm`}>
      {prs.map((p) => (
        <div key={p.n} className={`flex items-center gap-4 border-b ${line} px-4 py-3 last:border-0`}>
          <span className={`font-mono text-xs ${muted}`}>#{p.n}</span>
          <span className="flex-1">{p.title}</span>
          <Claim who={p.agent === 'Unlinked' ? undefined : p.agent} />
          {p.agent === 'Unlinked' && <span className={`text-xs ${muted}`}>Unlinked</span>}
          <span className={`text-xs ${p.state === 'Changes requested' ? 'text-rose-600' : muted}`}>{p.state}</span>
        </div>
      ))}
    </div>
  )
}

/* ---------- overlays ---------- */

function Modal({ onClose, children, top }: { onClose: () => void; children: React.ReactNode; top?: boolean }) {
  return (
    <div className={`fixed inset-0 z-40 flex justify-center bg-black/40 ${top ? 'items-start pt-[12vh]' : 'items-center'}`} onMouseDown={onClose}>
      <div className={`w-full max-w-lg rounded-xl border ${line} ${surface} shadow-2xl`} onMouseDown={(e) => e.stopPropagation()}>{children}</div>
    </div>
  )
}

export function CreateDialog({ s }: { s: Shell }) {
  const [title, setTitle] = useState('')
  const [type, setType] = useState<Issue['type']>('Task')
  const [bk, setBk] = useState(s.boardKey)
  return (
    <Modal onClose={() => s.setOverlay(null)} top>
      <form className="p-4" onSubmit={(e) => { e.preventDefault(); s.create(title, type, bk) }}>
        <div className={`mb-2 flex items-center gap-2 text-xs ${muted}`}>
          New issue on
          <select value={bk} onChange={(e) => setBk(e.target.value)} className={`rounded border ${line} bg-transparent px-1 py-0.5`}>
            {boards.map((b) => <option key={b.key} value={b.key}>{b.name} ({b.key})</option>)}
          </select>
          <select value={type} onChange={(e) => setType(e.target.value as Issue['type'])} className={`rounded border ${line} bg-transparent px-1 py-0.5`}>
            {['Epic', 'Story', 'Task', 'Bug', 'Spike'].map((t) => <option key={t}>{t}</option>)}
          </select>
        </div>
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Issue title" className="w-full bg-transparent text-lg outline-none" />
        <textarea placeholder="Description (Markdown)" className={`mt-2 h-20 w-full resize-none bg-transparent text-sm outline-none ${muted}`} />
        <div className="flex items-center justify-between">
          <span className={`text-xs ${muted}`}>Starts in Backlog · Needs triage</span>
          <button className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white dark:bg-zinc-100 dark:text-zinc-900">Create <Kbd k="↵" /></button>
        </div>
      </form>
    </Modal>
  )
}

export function Palette({ s }: { s: Shell }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const items: { label: string; hint?: string; run: () => void }[] = [
    { label: 'New issue', hint: 'C', run: () => s.setOverlay('create') },
    ...[...boardPages, ...crossPages].map((p) => ({ label: `Go to ${pageLabel[p]}`, hint: `G ${Object.keys(goKeys).find((k) => goKeys[k] === p)!.toUpperCase()}`, run: () => s.go(p) })),
    ...boards.map((b, n) => ({ label: `Switch board: ${b.name}`, hint: String(n + 1), run: () => s.switchBoard(b.key) })),
    { label: `Theme: ${s.dark ? 'light' : 'dark'}`, hint: 'T', run: () => { s.setDark(!s.dark); s.setOverlay(null) } },
    ...boards.flatMap((b) => b.issues.map((i) => ({ label: `${i.key} ${i.title}`, run: () => { s.switchBoard(b.key); i.type === 'Epic' ? s.go('epic', i.key) : s.go('list') } }))),
  ]
  const shown = items.filter((i) => i.label.toLowerCase().includes(q.toLowerCase())).slice(0, 9)
  return (
    <Modal onClose={() => s.setOverlay(null)} top>
      <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setSel(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(x + 1, shown.length - 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)) }
          if (e.key === 'Enter') shown[sel]?.run()
        }}
        placeholder="Type a command, page, board or issue key…" className={`w-full border-b ${line} bg-transparent px-4 py-3 outline-none`} />
      <div className="max-h-80 overflow-auto p-1">
        {shown.map((i, n) => (
          <button key={i.label} onMouseEnter={() => setSel(n)} onClick={i.run} className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm ${n === sel ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}>
            <span className="truncate">{i.label}</span>{i.hint && <Kbd k={i.hint} />}
          </button>
        ))}
      </div>
    </Modal>
  )
}

export function BoardSwitcherDialog({ s }: { s: Shell }) {
  return (
    <Modal onClose={() => s.setOverlay(null)} top>
      <div className={`border-b ${line} px-4 py-3 text-sm font-medium`}>Switch board</div>
      <div className="p-1">
        {boards.map((b, n) => (
          <button key={b.key} onClick={() => s.switchBoard(b.key)} className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${b.key === s.boardKey ? 'font-semibold' : ''}`}>
            <BoardBadge b={b} /> {b.name} <span className={`font-mono text-xs ${muted}`}>{b.key}</span><span className="ml-auto"><Kbd k={String(n + 1)} /></span>
          </button>
        ))}
        <div className={`px-3 py-2 text-sm ${muted}`}>+ New board…</div>
      </div>
    </Modal>
  )
}

export function Help({ s }: { s: Shell }) {
  const rows: [string, string][] = [
    ['⌘K / Ctrl K', 'Command palette (pages, boards, issues)'], ['C', 'New issue'], ['S', 'Switch board'], ['1-9', 'Jump to board N'],
    ['G then L / B / E', 'List / Board / Epics'], ['G then Q / R / P', 'Questions / Roster / PRs in flight'], ['T', 'Toggle light / dark'], ['[', 'Collapse / expand sidebar (variant A)'], ['?', 'This help'], ['Esc', 'Close'],
    ['← →', 'Prototype only: switch variant'],
  ]
  return (
    <Modal onClose={() => s.setOverlay(null)}>
      <div className={`border-b ${line} px-4 py-3 font-medium`}>Keyboard shortcuts</div>
      <table className="m-3 text-sm">
        <tbody>{rows.map(([k, d]) => <tr key={k}><td className="py-1 pr-6"><Kbd k={k} /></td><td>{d}</td></tr>)}</tbody>
      </table>
    </Modal>
  )
}

export function Overlays({ s }: { s: Shell }) {
  return (
    <>
      {s.overlay === 'create' && <CreateDialog s={s} />}
      {s.overlay === 'palette' && <Palette s={s} />}
      {s.overlay === 'switcher' && <BoardSwitcherDialog s={s} />}
      {s.overlay === 'help' && <Help s={s} />}
      {s.toast && <div className="fixed bottom-20 right-6 z-50 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white shadow-lg">{s.toast}</div>}
    </>
  )
}

export const ThemeButton = ({ s, className = '' }: { s: Shell; className?: string }) => (
  <button title="Toggle theme (T)" onClick={() => s.setDark(!s.dark)} className={`rounded-md px-2 py-1 text-sm hover:bg-zinc-200 dark:hover:bg-zinc-800 ${className}`}>{s.dark ? '☀' : '☾'}</button>
)
