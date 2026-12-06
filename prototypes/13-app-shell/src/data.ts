// THROWAWAY prototype for #13: fake, in-memory data only.

export type Category = 'Backlog' | 'Todo' | 'In progress' | 'In review' | 'Done'
export type TicketType = 'Epic' | 'Story' | 'Task' | 'Bug' | 'Spike'
export type Readiness = 'Needs triage' | 'Needs info' | 'Ready for agent' | 'Ready for human'

export type Issue = {
  key: string
  title: string
  type: TicketType
  status: Category
  readiness: Readiness
  epic?: string
  claim?: string
  blockedBy?: string[]
  prs?: number
}

export type Board = { key: string; name: string; color: string; issues: Issue[] }

export const columns: Category[] = ['Backlog', 'Todo', 'In progress', 'In review', 'Done']

const ash: Issue[] = [
  { key: 'ASH-1', title: 'Core API', type: 'Epic', status: 'In progress', readiness: 'Ready for human' },
  { key: 'ASH-2', title: 'Board UI', type: 'Epic', status: 'Todo', readiness: 'Ready for human' },
  { key: 'ASH-3', title: 'MCP server', type: 'Epic', status: 'Backlog', readiness: 'Needs triage' },
  { key: 'ASH-11', title: 'Create and list issues over HTTP', type: 'Story', status: 'Done', readiness: 'Ready for agent', epic: 'ASH-1', prs: 1 },
  { key: 'ASH-12', title: 'Parent and child links with cycle check', type: 'Story', status: 'In review', readiness: 'Ready for agent', epic: 'ASH-1', claim: 'night-loop-1', prs: 1 },
  { key: 'ASH-13', title: 'Blocked-by links across boards', type: 'Story', status: 'In progress', readiness: 'Ready for agent', epic: 'ASH-1', claim: 'night-loop-2' },
  { key: 'ASH-14', title: 'Claim next picks highest rank', type: 'Task', status: 'Todo', readiness: 'Ready for agent', epic: 'ASH-1', blockedBy: ['ASH-13'] },
  { key: 'ASH-15', title: 'Heartbeat expiry timers', type: 'Task', status: 'Todo', readiness: 'Needs info', epic: 'ASH-1' },
  { key: 'ASH-16', title: 'Board key rename keeps aliases', type: 'Bug', status: 'Todo', readiness: 'Ready for agent', epic: 'ASH-1' },
  { key: 'ASH-21', title: 'Status columns with epic rows', type: 'Story', status: 'Todo', readiness: 'Ready for human', epic: 'ASH-2', claim: 'Emil' },
  { key: 'ASH-22', title: 'Drag a card between columns', type: 'Story', status: 'Backlog', readiness: 'Needs triage', epic: 'ASH-2', blockedBy: ['ASH-21'] },
  { key: 'ASH-23', title: 'Evaluate dnd-kit 0.6 upgrade', type: 'Spike', status: 'Backlog', readiness: 'Needs triage', epic: 'ASH-2' },
  { key: 'ASH-31', title: 'Workflow tool: hand back', type: 'Story', status: 'Backlog', readiness: 'Needs info', epic: 'ASH-3' },
  { key: 'ASH-40', title: 'Write the README quick start', type: 'Task', status: 'Todo', readiness: 'Ready for agent', claim: 'night-loop-3' },
]

const kin: Issue[] = [
  { key: 'KIN-1', title: 'Camera and look', type: 'Epic', status: 'In progress', readiness: 'Ready for human' },
  { key: 'KIN-2', title: 'Low-res SubViewport pipeline', type: 'Story', status: 'In progress', readiness: 'Ready for human', epic: 'KIN-1', claim: 'Emil' },
  { key: 'KIN-3', title: 'Vertex snap shader', type: 'Task', status: 'Todo', readiness: 'Ready for agent', epic: 'KIN-1' },
  { key: 'KIN-4', title: 'Dither and fog pass', type: 'Task', status: 'Backlog', readiness: 'Needs triage', epic: 'KIN-1', blockedBy: ['KIN-3'] },
  { key: 'KIN-5', title: 'Pin Godot version in CI', type: 'Task', status: 'Done', readiness: 'Ready for agent' },
]

const soul: Issue[] = [
  { key: 'SOUL-1', title: 'Vertical slice pitch', type: 'Epic', status: 'Backlog', readiness: 'Needs triage' },
  { key: 'SOUL-2', title: 'Combat feel reference list', type: 'Spike', status: 'Backlog', readiness: 'Ready for human', epic: 'SOUL-1' },
]

export const boards: Board[] = [
  { key: 'ASH', name: 'Ashlog', color: 'bg-orange-500', issues: ash },
  { key: 'KIN', name: 'Kindling', color: 'bg-emerald-500', issues: kin },
  { key: 'SOUL', name: 'Dream game', color: 'bg-violet-500', issues: soul },
]

export const questions = [
  { issue: 'ASH-15', board: 'ASH', q: 'Should the dead timer also cancel open questions?', waiting: 3, agent: 'night-loop-2' },
  { issue: 'ASH-31', board: 'ASH', q: 'Hand back with no PR: allowed for docs-only work?', waiting: 1, agent: 'night-loop-1' },
]

export const roster = [
  { name: 'night-loop-1', harness: 'Claude Code', state: 'Idle', holds: '', beat: '4 min ago' },
  { name: 'night-loop-2', harness: 'Claude Code', state: 'Working', holds: 'ASH-13', beat: '20 s ago' },
  { name: 'night-loop-3', harness: 'Claude Code', state: 'Stale', holds: 'ASH-40', beat: '72 min ago' },
]

export const prs = [
  { n: 41, title: 'ASH-12 parent links with cycle check', agent: 'night-loop-1', state: 'Changes requested' },
  { n: 42, title: 'ASH-13 blocked-by across boards (draft)', agent: 'night-loop-2', state: 'Draft' },
  { n: 39, title: 'Bump biome', agent: 'Unlinked', state: 'Open' },
]

export const isBlocked = (b: Board, i: Issue) =>
  (i.blockedBy ?? []).some((k) => b.issues.find((x) => x.key === k)?.status !== 'Done')
