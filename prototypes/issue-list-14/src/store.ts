// PROTOTYPE (#14): in-memory fake data and the hierarchy rules from ADR 0002.
// Throwaway. No persistence; reload resets everything.
import { useSyncExternalStore } from 'react'

export type TicketType = 'Epic' | 'Story' | 'Task' | 'Bug' | 'Spike'
export const TYPES: TicketType[] = ['Epic', 'Story', 'Task', 'Bug', 'Spike']
export type StatusCat = 'Backlog' | 'Todo' | 'In progress' | 'In review' | 'Done' | 'Canceled'
export const STATUSES: StatusCat[] = ['Backlog', 'Todo', 'In progress', 'In review', 'Done', 'Canceled']
export type Readiness = 'Needs triage' | 'Needs info' | 'Ready for agent' | 'Ready for human'
export const READINESS: Readiness[] = ['Needs triage', 'Needs info', 'Ready for agent', 'Ready for human']

export interface Issue {
  key: string
  title: string
  type: TicketType
  status: StatusCat
  readiness: Readiness
  parent: string | null
  blockedBy: string[]
  labels: string[]
  claim: string | null
  rank: number
  description: string
}

let n = 0
const mk = (
  title: string,
  type: TicketType,
  status: StatusCat,
  parent: string | null,
  extra: Partial<Issue> = {},
): Issue => ({
  key: `ASH-${++n}`,
  title,
  type,
  status,
  readiness: type === 'Epic' ? 'Ready for human' : 'Ready for agent',
  parent,
  blockedBy: [],
  labels: [],
  claim: null,
  rank: 1000 - n,
  description: '',
  ...extra,
})

const seed: Issue[] = [
  mk('Boards and issues core', 'Epic', 'In progress', null), // 1
  mk('Agent pickup and runs', 'Epic', 'Todo', null), // 2
  mk('GitHub integration', 'Epic', 'Backlog', null), // 3
  mk('Create issue API with board key', 'Story', 'Done', 'ASH-1'), // 4
  mk('Issue list with filters', 'Story', 'In progress', 'ASH-1', { claim: 'night-loop-1' }), // 5
  mk('Filter by type, status, epic', 'Task', 'In review', 'ASH-5', { labels: ['ui'] }), // 6
  mk('Quick create row', 'Task', 'Todo', 'ASH-5', { labels: ['ui'] }), // 7
  mk('Parent picker rejects cycles', 'Task', 'Todo', 'ASH-5', { blockedBy: ['ASH-4'] }), // 8
  mk('Archive instead of delete', 'Story', 'Todo', 'ASH-1', { readiness: 'Needs info' }), // 9
  mk('Board key validation crashes on emoji', 'Bug', 'Todo', 'ASH-1', { labels: ['bug-bash'], readiness: 'Needs triage' }), // 10
  mk('claim_next picks highest rank', 'Story', 'Todo', 'ASH-2', { blockedBy: ['ASH-5'] }), // 11
  mk('Heartbeat expiry timers', 'Task', 'Backlog', 'ASH-11'), // 12
  mk('Stale vs dead thresholds per board', 'Spike', 'Backlog', 'ASH-2', { readiness: 'Ready for human' }), // 13
  mk('Roster view', 'Story', 'Backlog', 'ASH-2', { blockedBy: ['ASH-11', 'ASH-13'] }), // 14
  mk('ETag polling for watched repos', 'Story', 'Backlog', 'ASH-3'), // 15
  mk('Link PRs by issue key in branch name', 'Task', 'Backlog', 'ASH-15', { blockedBy: ['ASH-4'] }), // 16
  mk('PAT warning banner is unreadable in dark mode', 'Bug', 'In progress', 'ASH-3', { claim: 'Emil', labels: ['ui'] }), // 17
  mk('Investigate GitHub App manifest flow', 'Spike', 'Done', 'ASH-3'), // 18
  mk('Write README quick start', 'Task', 'Todo', null, { readiness: 'Ready for human', labels: ['docs'] }), // 19
  mk('Old migration notes cleanup', 'Task', 'Canceled', null), // 20
]

// ---- store ----
type State = { issues: Issue[]; log: string[]; next: number }
let state: State = { issues: seed, log: ['Loaded 20 fake issues on board ASH'], next: n + 1 }
const subs = new Set<() => void>()
const set = (s: State) => {
  state = s
  subs.forEach((f) => f())
}
const log = (msg: string) => [`${new Date().toTimeString().slice(0, 8)} ${msg}`, ...state.log].slice(0, 30)

export const useStore = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => state,
  )

export const get = (key: string | null) => state.issues.find((i) => i.key === key) ?? null
export const byKey = (issues: Issue[], key: string | null) => issues.find((i) => i.key === key) ?? null

// ---- derived ----
export const isClosed = (i: Issue) => i.status === 'Done' || i.status === 'Canceled'
export const isBlocked = (issues: Issue[], i: Issue) =>
  i.blockedBy.some((k) => {
    const b = byKey(issues, k)
    return b && !isClosed(b)
  })
export const epicOf = (issues: Issue[], i: Issue): Issue | null => {
  let cur: Issue | null = i
  while (cur) {
    if (cur.type === 'Epic') return cur
    cur = byKey(issues, cur.parent)
  }
  return null
}
export const depth = (issues: Issue[], i: Issue): number => {
  let d = 0
  let cur = byKey(issues, i.parent)
  while (cur) {
    d++
    cur = byKey(issues, cur.parent)
  }
  return d
}
export const children = (issues: Issue[], key: string | null) =>
  issues.filter((i) => i.parent === key).sort((a, b) => b.rank - a.rank)
const ancestors = (issues: Issue[], key: string | null): string[] => {
  const out: string[] = []
  let cur = byKey(issues, key)
  while (cur?.parent) {
    out.push(cur.parent)
    cur = byKey(issues, cur.parent)
  }
  return out
}
const descendants = (issues: Issue[], key: string): string[] =>
  children(issues, key).flatMap((c) => [c.key, ...descendants(issues, c.key)])
const subtreeHeight = (issues: Issue[], key: string): number =>
  Math.max(0, ...children(issues, key).map((c) => 1 + subtreeHeight(issues, c.key)))

// ---- rules (ADR 0002). Returns an error naming the path, or null. ----
export function parentError(issues: Issue[], key: string, parentKey: string | null): string | null {
  const me = byKey(issues, key)!
  if (parentKey === null) return null
  const p = byKey(issues, parentKey)
  if (!p) return `No issue ${parentKey}`
  if (me.type === 'Epic') return `${key} is an Epic; epics never have a parent`
  if (parentKey === key) return `${key} can't be its own parent`
  if (descendants(issues, key).includes(parentKey)) {
    const up = ancestors(issues, parentKey)
    const chain = [...up.slice(0, up.indexOf(key) + 1).reverse(), parentKey]
    return `${parentKey} is already under ${key} (${chain.join(' → ')}); that would make a loop`
  }
  const newDepth = depth(issues, p) + 1
  if (newDepth + subtreeHeight(issues, key) > 2)
    return `Only 3 levels: ${[...ancestors(issues, parentKey).reverse(), parentKey, key].join(' → ')}${subtreeHeight(issues, key) ? ' → (children)' : ''} would be too deep`
  return null
}

export function blockerError(issues: Issue[], key: string, blockerKey: string): string | null {
  const me = byKey(issues, key)!
  const b = byKey(issues, blockerKey)
  if (!b) return `No issue ${blockerKey}`
  if (blockerKey === key) return `${key} can't block itself`
  if (me.blockedBy.includes(blockerKey)) return `${key} is already blocked by ${blockerKey}`
  if (ancestors(issues, key).includes(blockerKey)) return `${blockerKey} is an ancestor of ${key}; use parent/child, not blocked-by`
  if (descendants(issues, key).includes(blockerKey)) return `${blockerKey} is under ${key}; use parent/child, not blocked-by`
  // cycle: does blocker (transitively) wait on me?
  const path = findBlockPath(issues, blockerKey, key, [blockerKey])
  if (path) return `Cycle: ${[key, ...path].join(' blocked by ')}`
  return null
}
function findBlockPath(issues: Issue[], from: string, to: string, path: string[]): string[] | null {
  const f = byKey(issues, from)
  if (!f) return null
  for (const k of f.blockedBy) {
    if (k === to) return [...path, to]
    if (path.includes(k)) continue
    const r = findBlockPath(issues, k, to, [...path, k])
    if (r) return r
  }
  return null
}

// ---- actions ----
export function create(title: string, opts: Partial<Issue> = {}): Issue {
  const issue: Issue = {
    key: `ASH-${state.next}`,
    title,
    type: 'Task',
    status: 'Todo',
    readiness: 'Needs triage',
    parent: null,
    blockedBy: [],
    labels: [],
    claim: null,
    rank: Math.min(...state.issues.map((i) => i.rank)) - 1, // bottom unless told
    description: '',
    ...opts,
  }
  if (issue.type === 'Epic') issue.parent = null
  set({ issues: [...state.issues, issue], next: state.next + 1, log: log(`Created ${issue.key} "${title}" (${issue.type}${issue.parent ? ` under ${issue.parent}` : ''})`) })
  return issue
}

export function update(key: string, patch: Partial<Issue>, what?: string) {
  if (patch.type === 'Epic') {
    const me = get(key)!
    if (me.parent) return `Make ${key} top level before turning it into an Epic`
    if (subtreeHeight(state.issues, key) > 1) return `${key} has sub-issues two levels down; an Epic would make 4 levels`
  }
  set({
    ...state,
    issues: state.issues.map((i) => (i.key === key ? { ...i, ...patch } : i)),
    log: log(`${key}: ${what ?? Object.entries(patch).map(([k, v]) => `${k} → ${JSON.stringify(v)}`).join(', ')}`),
  })
  return null
}

export function setParent(key: string, parentKey: string | null): string | null {
  const err = parentError(state.issues, key, parentKey)
  if (err) {
    set({ ...state, log: log(`Rejected: ${err}`) })
    return err
  }
  update(key, { parent: parentKey }, parentKey ? `parent → ${parentKey}` : 'parent removed (top level)')
  return null
}

export function addBlocker(key: string, blockerKey: string): string | null {
  const err = blockerError(state.issues, key, blockerKey)
  if (err) {
    set({ ...state, log: log(`Rejected: ${err}`) })
    return err
  }
  update(key, { blockedBy: [...get(key)!.blockedBy, blockerKey] }, `now blocked by ${blockerKey}`)
  return null
}

export function removeBlocker(key: string, blockerKey: string) {
  update(key, { blockedBy: get(key)!.blockedBy.filter((k) => k !== blockerKey) }, `no longer blocked by ${blockerKey}`)
}

// ---- filters ----
export interface Filters {
  types: TicketType[]
  statuses: StatusCat[]
  epics: string[] // epic keys, or '__none' for no epic
  text: string
}
export const emptyFilters: Filters = { types: [], statuses: [], epics: [], text: '' }
export function applyFilters(issues: Issue[], f: Filters) {
  return issues.filter((i) => {
    if (f.types.length && !f.types.includes(i.type)) return false
    if (f.statuses.length && !f.statuses.includes(i.status)) return false
    if (f.epics.length) {
      const e = epicOf(issues, i)
      const k = e?.key ?? '__none'
      if (!f.epics.includes(k)) return false
    }
    if (f.text && !`${i.key} ${i.title}`.toLowerCase().includes(f.text.toLowerCase())) return false
    return true
  })
}
