// PROTOTYPE (#14): small shared pieces. Layouts are NOT shared between variants.
import { useEffect, useRef, useState } from 'react'
import { type Issue, type StatusCat, type TicketType, isBlocked, useStore } from './store'

export const typeColor: Record<TicketType, string> = {
  Epic: 'bg-violet-500/20 text-violet-300 ring-violet-500/40',
  Story: 'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40',
  Task: 'bg-sky-500/20 text-sky-300 ring-sky-500/40',
  Bug: 'bg-rose-500/20 text-rose-300 ring-rose-500/40',
  Spike: 'bg-amber-500/20 text-amber-300 ring-amber-500/40',
}
export const typeIcon: Record<TicketType, string> = { Epic: '◆', Story: '▣', Task: '✓', Bug: '✕', Spike: '⚡' }
export const statusColor: Record<StatusCat, string> = {
  Backlog: 'text-zinc-400',
  Todo: 'text-zinc-200',
  'In progress': 'text-sky-300',
  'In review': 'text-amber-300',
  Done: 'text-emerald-400',
  Canceled: 'text-zinc-500 line-through',
}
export const statusDot: Record<StatusCat, string> = {
  Backlog: '○',
  Todo: '◌',
  'In progress': '◐',
  'In review': '◕',
  Done: '●',
  Canceled: '⊘',
}

export function TypeBadge({ t, short }: { t: TicketType; short?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ${typeColor[t]}`}>
      {typeIcon[t]}
      {!short && t}
    </span>
  )
}

export function BlockedTag({ issue }: { issue: Issue }) {
  const { issues } = useStore()
  if (!isBlocked(issues, issue)) return null
  return <span className="rounded bg-rose-600/30 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-300">Blocked</span>
}

export function ClaimTag({ issue }: { issue: Issue }) {
  if (!issue.claim) return null
  const agent = issue.claim.includes('-')
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] ${agent ? 'bg-cyan-500/15 text-cyan-300' : 'bg-zinc-700 text-zinc-200'}`}>
      {agent ? '🤖 ' : '👤 '}
      {issue.claim}
    </span>
  )
}

/** Searchable issue picker used for "set parent" and "add blocker". */
export function IssuePicker({
  exclude = [],
  filter,
  onPick,
  placeholder,
  autoFocus,
  onClose,
  allowNone,
}: {
  exclude?: string[]
  filter?: (i: Issue) => boolean
  onPick: (key: string | null) => void
  placeholder: string
  autoFocus?: boolean
  onClose?: () => void
  allowNone?: string
}) {
  const { issues } = useStore()
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])
  const list = issues
    .filter((i) => !exclude.includes(i.key) && (!filter || filter(i)))
    .filter((i) => `${i.key} ${i.title}`.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 8)
  const opts: (Issue | null)[] = allowNone ? [null, ...list] : list
  return (
    <div className="w-80 rounded-lg border border-zinc-700 bg-zinc-900 shadow-2xl">
      <input
        ref={ref}
        value={q}
        onChange={(e) => (setQ(e.target.value), setHi(0))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') (e.preventDefault(), setHi((h) => Math.min(h + 1, opts.length - 1)))
          if (e.key === 'ArrowUp') (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)))
          if (e.key === 'Enter' && opts[hi] !== undefined) onPick(opts[hi]?.key ?? null)
          if (e.key === 'Escape') onClose?.()
        }}
        placeholder={placeholder}
        className="w-full border-b border-zinc-700 bg-transparent px-3 py-2 text-sm outline-none"
      />
      <ul className="max-h-64 overflow-auto py-1 text-sm">
        {opts.map((i, idx) => (
          <li
            key={i?.key ?? 'none'}
            onMouseDown={(e) => (e.preventDefault(), onPick(i?.key ?? null))}
            onMouseEnter={() => setHi(idx)}
            className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${hi === idx ? 'bg-zinc-800' : ''}`}
          >
            {i ? (
              <>
                <TypeBadge t={i.type} short />
                <span className="text-zinc-400">{i.key}</span>
                <span className="truncate">{i.title}</span>
              </>
            ) : (
              <span className="italic text-zinc-400">{allowNone}</span>
            )}
          </li>
        ))}
        {!opts.length && <li className="px-3 py-2 text-zinc-500">No match</li>}
      </ul>
    </div>
  )
}

/** Rule errors from the server would show like this (names the offending path). */
export function ErrorNote({ msg, onClose }: { msg: string | null; onClose: () => void }) {
  if (!msg) return null
  return (
    <div className="mt-2 flex items-start gap-2 rounded border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
      <span>⚠</span>
      <span className="flex-1">{msg}</span>
      <button onClick={onClose} className="text-rose-300 hover:text-white">
        ✕
      </button>
    </div>
  )
}

/** Surfaces the in-memory state so you can see what each action did. */
export function StateLog() {
  const { log } = useStore()
  const [open, setOpen] = useState(false)
  return (
    <div className="fixed bottom-4 left-4 z-50 w-96 text-xs">
      {open && (
        <ul className="mb-2 max-h-60 overflow-auto rounded-lg border border-yellow-500/40 bg-black/90 p-2 font-mono text-yellow-100">
          {log.map((l, i) => (
            <li key={i} className={i === 0 ? 'text-yellow-300' : 'text-yellow-100/60'}>
              {l}
            </li>
          ))}
        </ul>
      )}
      <button onClick={() => setOpen(!open)} className="rounded-full bg-yellow-400 px-3 py-1 font-semibold text-black shadow-lg">
        {open ? 'Hide' : 'Show'} change log · {log[0]?.replace(/^\S+ /, '').slice(0, 40)}
      </button>
    </div>
  )
}
