// THROWAWAY prototype for #13. Variant C: board rail (one icon per board) + keyboard first. Views are a segmented control,
// create is a floating button, everything else lives in the palette.
import { boards, questions, roster } from './data'
import { BoardBadge, Kbd, PageBody, boardPages, line, muted, pageLabel, type Shell } from './shared'

export const name = 'Board rail + palette'

export function VariantC({ s }: { s: Shell }) {
  const railBtn = (active: boolean) =>
    `relative flex h-10 w-10 items-center justify-center rounded-xl text-lg ${active ? 'ring-2 ring-zinc-900 ring-offset-2 ring-offset-zinc-200 dark:ring-zinc-100 dark:ring-offset-zinc-900' : 'opacity-80 hover:opacity-100'}`
  const cross = s.page === 'queue' || s.page === 'roster' || s.page === 'prs'
  return (
    <div className="flex h-full bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <nav className="flex w-16 shrink-0 flex-col items-center gap-3 bg-zinc-200 py-3 dark:bg-zinc-900">
        {boards.map((b, n) => (
          <button key={b.key} title={`${b.name} (${n + 1})`} onClick={() => { s.switchBoard(b.key); if (cross) s.go('board') }} className={railBtn(!cross && b.key === s.boardKey)}>
            <BoardBadge b={b} size="lg" />
          </button>
        ))}
        <button title="New board" className={`flex h-10 w-10 items-center justify-center rounded-xl border-2 border-dashed border-zinc-400 ${muted}`}>+</button>
        <div className="mt-auto flex flex-col items-center gap-3">
          <button title="Questions (G Q)" onClick={() => s.go('queue')} className={railBtn(s.page === 'queue') + ' bg-white dark:bg-zinc-800'}>
            ?<span className="absolute -right-1 -top-1 rounded-full bg-amber-500 px-1 text-[9px] font-bold text-white">{questions.length}</span>
          </button>
          <button title="Roster (G R)" onClick={() => s.go('roster')} className={railBtn(s.page === 'roster') + ' bg-white text-sm dark:bg-zinc-800'}>⚙
            <span className="absolute bottom-0.5 right-0.5 flex gap-px">{roster.map((r) => <span key={r.name} className={`h-1.5 w-1.5 rounded-full ${r.state === 'Working' ? 'bg-emerald-500' : r.state === 'Stale' ? 'bg-amber-500' : 'bg-zinc-400'}`} />)}</span>
          </button>
          <button title="PRs in flight (G P)" onClick={() => s.go('prs')} className={railBtn(s.page === 'prs') + ' bg-white text-sm dark:bg-zinc-800'}>⑂</button>
          <button title="Theme (T)" onClick={() => s.setDark(!s.dark)} className="text-sm">{s.dark ? '☀' : '☾'}</button>
        </div>
      </nav>
      <main className="relative flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl px-8 py-6">
          <div className="mb-5 flex flex-wrap items-center gap-4">
            <div>
              <div className={`text-xs ${muted}`}>{cross ? 'All boards' : `${s.board.key} board`}</div>
              <h1 className="text-2xl font-bold tracking-tight">{cross ? pageLabel[s.page] : s.board.name}</h1>
            </div>
            {!cross && (
              <div className={`flex rounded-lg border ${line} bg-white p-0.5 text-sm dark:bg-zinc-900`}>
                {boardPages.map((p) => (
                  <button key={p} onClick={() => s.go(p)} className={`rounded-md px-3 py-1 ${s.page === p || (p === 'epics' && s.page === 'epic') ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : muted}`}>{pageLabel[p]}</button>
                ))}
              </div>
            )}
            <button onClick={() => s.setOverlay('palette')} className={`ml-auto flex items-center gap-3 rounded-lg border ${line} bg-white px-3 py-1.5 text-sm dark:bg-zinc-900 ${muted}`}>
              Do anything… <Kbd k="⌘K" />
            </button>
          </div>
          {s.page === 'epic' && <button onClick={() => s.go('epics')} className={`mb-3 text-sm ${muted}`}>← Epics</button>}
          <PageBody s={s} />
        </div>
        <button onClick={() => s.setOverlay('create')} title="New issue (C)" className="fixed bottom-20 right-8 flex h-14 w-14 items-center justify-center rounded-full bg-zinc-900 text-2xl text-white shadow-xl dark:bg-zinc-100 dark:text-zinc-900">+</button>
      </main>
    </div>
  )
}
