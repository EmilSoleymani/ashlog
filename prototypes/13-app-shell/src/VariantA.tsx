// THROWAWAY prototype for #13. Variant A: left sidebar (board switcher on top, board nav, cross-board section).
import { useEffect, useState } from 'react'
import { boards, questions, roster } from './data'
import { BoardBadge, Kbd, PageBody, ThemeButton, boardPages, crossPages, line, muted, pageLabel, type Shell } from './shared'

export const name = 'Sidebar (« or [ collapses to rail)'

export function VariantA({ s }: { s: Shell }) {
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('proto13-collapsed') === '1' } catch { return false } })
  useEffect(() => { try { localStorage.setItem('proto13-collapsed', collapsed ? '1' : '0') } catch { /* sandbox */ } }, [collapsed])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return
      if (e.key === '[') setCollapsed((c) => !c)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])
  const item = (active: boolean) =>
    `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${active ? 'bg-zinc-200 font-medium dark:bg-zinc-800' : 'hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60'}`
  const railItem = (active: boolean) =>
    `flex h-9 w-9 items-center justify-center rounded-lg text-sm ${active ? 'bg-zinc-200 dark:bg-zinc-800' : 'hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60'}`
  const epics = s.issues.filter((i) => i.type === 'Epic')
  const working = roster.filter((r) => r.state === 'Working').length
  return (
    <div className="flex h-full bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      {collapsed ? (
      <aside className={`flex w-16 shrink-0 flex-col items-center gap-2 border-r ${line} py-2`}>
        {boards.map((b, n) => (
          <button key={b.key} title={`${b.name} (${n + 1})`} onClick={() => s.switchBoard(b.key)}
            className={`rounded-xl p-0.5 ${b.key === s.boardKey && !crossPages.includes(s.page) ? 'ring-2 ring-zinc-900 dark:ring-zinc-100' : 'opacity-70 hover:opacity-100'}`}>
            <BoardBadge b={b} size="lg" />
          </button>
        ))}
        <div className={`my-1 w-8 border-t ${line}`} />
        <button title="New issue (C)" onClick={() => s.setOverlay('create')} className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-900 text-lg text-white dark:bg-zinc-100 dark:text-zinc-900">+</button>
        <button title="Search (⌘K)" onClick={() => s.setOverlay('palette')} className={railItem(false)}>⌕</button>
        {boardPages.map((p) => (
          <button key={p} title={`${pageLabel[p]} (G ${p[0].toUpperCase()})`} onClick={() => s.go(p)} className={railItem(s.page === p || (p === 'epics' && s.page === 'epic'))}>
            {p === 'list' ? '☰' : p === 'board' ? '▦' : '◆'}
          </button>
        ))}
        <div className={`my-1 w-8 border-t ${line}`} />
        {crossPages.map((p) => (
          <button key={p} title={`${pageLabel[p]}, all boards`} onClick={() => s.go(p)} className={railItem(s.page === p) + ' relative'}>
            {p === 'queue' ? '?' : p === 'roster' ? '⚙' : '⑂'}
            {p === 'queue' && <span className="absolute -right-1 -top-1 rounded-full bg-amber-500 px-1 text-[9px] font-bold text-white">{questions.length}</span>}
          </button>
        ))}
        <div className="mt-auto flex flex-col items-center gap-1">
          <ThemeButton s={s} />
          <button title="Expand sidebar ([)" onClick={() => setCollapsed(false)} className={railItem(false)}>»</button>
        </div>
      </aside>
      ) : (
      <aside className={`flex w-60 shrink-0 flex-col border-r ${line} p-2`}>
        <div className="relative">
          <button onClick={() => setOpen(!open)} className={item(false) + ' font-semibold'}>
            <BoardBadge b={s.board} /> {s.board.name} <span className={`ml-auto ${muted}`}>▾</span>
          </button>
          {open && (
            <div className={`absolute left-0 right-0 z-30 mt-1 rounded-lg border ${line} bg-white p-1 shadow-xl dark:bg-zinc-900`}>
              {boards.map((b, n) => (
                <button key={b.key} onClick={() => { s.switchBoard(b.key); setOpen(false) }} className={item(b.key === s.boardKey)}>
                  <BoardBadge b={b} /> {b.name}<span className="ml-auto"><Kbd k={String(n + 1)} /></span>
                </button>
              ))}
              <div className={`px-2 py-1.5 text-sm ${muted}`}>+ New board</div>
            </div>
          )}
        </div>
        <button onClick={() => s.setOverlay('create')} className="mt-2 flex items-center justify-between rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white dark:bg-zinc-100 dark:text-zinc-900">
          + New issue <Kbd k="C" />
        </button>
        <button onClick={() => s.setOverlay('palette')} className={`mt-2 flex items-center justify-between rounded-md border ${line} px-2 py-1.5 text-sm ${muted}`}>
          Search… <Kbd k="⌘K" />
        </button>

        <div className={`mb-1 mt-5 px-2 text-[11px] font-semibold uppercase tracking-wide ${muted}`}>{s.board.key}</div>
        {boardPages.map((p) => (
          <button key={p} onClick={() => s.go(p)} className={item(s.page === p)}>{pageLabel[p]}</button>
        ))}
        <div className="ml-3 border-l border-zinc-200 pl-2 dark:border-zinc-800">
          {epics.map((e) => (
            <button key={e.key} onClick={() => s.go('epic', e.key)} className={item(s.page === 'epic' && s.epicKey === e.key) + ' text-xs'}>
              <span className="text-violet-500">◆</span> {e.title}
            </button>
          ))}
        </div>

        <div className={`mb-1 mt-5 px-2 text-[11px] font-semibold uppercase tracking-wide ${muted}`}>All boards</div>
        {crossPages.map((p) => (
          <button key={p} onClick={() => s.go(p)} className={item(s.page === p)}>
            {pageLabel[p]}
            {p === 'queue' && <span className="ml-auto rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">{questions.length}</span>}
            {p === 'roster' && <span className={`ml-auto text-[10px] ${muted}`}>{working} working</span>}
          </button>
        ))}

        <div className="mt-auto flex items-center justify-between px-1 pt-2">
          <span className={`text-xs ${muted}`}>Emil</span>
          <span className="flex gap-1">
            <button onClick={() => s.setOverlay('help')} className="rounded-md px-2 py-1 text-sm hover:bg-zinc-200 dark:hover:bg-zinc-800">?</button>
            <ThemeButton s={s} />
            <button title="Collapse sidebar ([)" onClick={() => setCollapsed(true)} className="rounded-md px-2 py-1 text-sm hover:bg-zinc-200 dark:hover:bg-zinc-800">«</button>
          </span>
        </div>
      </aside>
      )}
      <main className="flex-1 overflow-auto">
        <header className={`sticky top-0 z-10 flex items-center gap-2 border-b ${line} bg-zinc-50/90 px-6 py-3 backdrop-blur dark:bg-zinc-950/90`}>
          <span className={`text-sm ${muted}`}>{crossPages.includes(s.page) ? 'All boards' : s.board.name} /</span>
          <h1 className="text-sm font-semibold">{s.page === 'epic' ? s.issues.find((i) => i.key === s.epicKey)?.title ?? 'Epic' : pageLabel[s.page]}</h1>
        </header>
        <div className="p-6"><PageBody s={s} /></div>
      </main>
    </div>
  )
}
