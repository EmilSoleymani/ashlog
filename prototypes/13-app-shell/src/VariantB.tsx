// THROWAWAY prototype for #13. Variant B: top bar only. Board as a breadcrumb menu, views as tabs, agents live in the header.
import { useState } from 'react'
import { boards, questions, roster } from './data'
import { BoardBadge, Kbd, PageBody, ThemeButton, boardPages, line, muted, pageLabel, type Shell } from './shared'

export const name = 'Top bar'

export function VariantB({ s }: { s: Shell }) {
  const [open, setOpen] = useState(false)
  const tab = (active: boolean) =>
    `px-3 py-3 text-sm border-b-2 ${active ? 'border-orange-500 font-medium' : `border-transparent ${muted} hover:text-zinc-900 dark:hover:text-zinc-100`}`
  return (
    <div className="flex h-full flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className={`flex items-center gap-3 border-b ${line} bg-white px-4 dark:bg-zinc-900`}>
        <span className="font-black tracking-tight text-orange-600">ashlog</span>
        <span className={muted}>/</span>
        <div className="relative">
          <button onClick={() => setOpen(!open)} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <BoardBadge b={s.board} /> {s.board.name} <span className={muted}>▾</span>
          </button>
          {open && (
            <div className={`absolute left-0 z-30 mt-1 w-56 rounded-lg border ${line} bg-white p-1 shadow-xl dark:bg-zinc-900`}>
              {boards.map((b, n) => (
                <button key={b.key} onClick={() => { s.switchBoard(b.key); setOpen(false) }} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  <BoardBadge b={b} /> {b.name} <span className="ml-auto"><Kbd k={String(n + 1)} /></span>
                </button>
              ))}
            </div>
          )}
        </div>
        <nav className="ml-2 flex">
          {boardPages.map((p) => (
            <button key={p} onClick={() => s.go(p)} className={tab(s.page === p || (p === 'epics' && s.page === 'epic'))}>{pageLabel[p]}</button>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <button onClick={() => s.setOverlay('palette')} className={`hidden w-56 items-center justify-between rounded-md border ${line} px-2 py-1 text-sm md:flex ${muted}`}>
            Search or jump… <Kbd k="⌘K" />
          </button>
          <button onClick={() => s.go('roster')} title="Roster" className={`flex items-center gap-1 rounded-md px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${s.page === 'roster' ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}>
            {roster.map((r) => (
              <span key={r.name} title={`${r.name}: ${r.state}`} className={`flex h-6 w-6 items-center justify-center rounded-full text-[9px] font-bold text-white ${r.state === 'Working' ? 'bg-emerald-500' : r.state === 'Stale' ? 'bg-amber-500' : 'bg-zinc-400'}`}>
                {r.name.slice(-1)}
              </span>
            ))}
          </button>
          <button onClick={() => s.go('prs')} className={`rounded-md px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${s.page === 'prs' ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}>PRs</button>
          <button onClick={() => s.go('queue')} title="Questions" className={`relative rounded-md px-2 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${s.page === 'queue' ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}>
            🔔<span className="absolute -right-0.5 -top-0.5 rounded-full bg-amber-500 px-1 text-[9px] font-bold text-white">{questions.length}</span>
          </button>
          <ThemeButton s={s} />
          <button onClick={() => s.setOverlay('create')} className="rounded-md bg-orange-600 px-3 py-1 text-sm font-medium text-white">+ New</button>
        </div>
      </header>
      <main className="flex-1 overflow-auto px-6 py-5">
        <div className="mb-4 flex items-baseline gap-3">
          <h1 className="text-lg font-semibold">{s.page === 'epic' ? s.issues.find((i) => i.key === s.epicKey)?.title : pageLabel[s.page]}</h1>
          {['queue', 'roster', 'prs'].includes(s.page) && <span className={`text-xs ${muted}`}>across all boards</span>}
        </div>
        <PageBody s={s} />
      </main>
      <footer className={`border-t ${line} px-4 py-1 text-[11px] ${muted}`}>
        Press <Kbd k="?" /> for shortcuts
      </footer>
    </div>
  )
}
