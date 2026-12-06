// PROTOTYPE for #16. Throwaway mock data, in memory only.

export type Category = "Backlog" | "Todo" | "In progress" | "In review" | "Done" | "Canceled";
export type Readiness = "Needs triage" | "Needs info" | "Ready for agent" | "Ready for human";
export type TicketType = "Epic" | "Story" | "Task" | "Bug" | "Spike";
export type Tier = "Frontier" | "Standard" | "Light";

export type Actor =
  | { kind: "person"; name: string }
  | { kind: "agent"; name: string; harness: string; session?: string };

export interface Issue {
  key: string;
  title: string;
  type: TicketType;
  column: string; // the board's column name
  category: Category;
  readiness: Readiness;
  tier?: Tier;
  claim?: Actor;
  blockedBy?: string[];
  needsRework?: boolean;
  prs?: number[];
  children?: Issue[];
}

export const emil: Actor = { kind: "person", name: "Emil" };
export const loop2: Actor = { kind: "agent", name: "night-loop-2", harness: "Claude Code", session: "#" };
export const loop3: Actor = { kind: "agent", name: "night-loop-3", harness: "Claude Code", session: "#" };

export const epic = {
  key: "ASH-12",
  title: "Agents pick up work with claim next",
  column: "In progress",
  category: "In progress" as Category,
  readiness: "Ready for agent" as Readiness,
  tier: "Standard" as Tier,
  labels: ["agent-core", "v1"],
  repos: ["EmilSoleymani/ashlog"],
  createdBy: emil,
  created: "Nov 28",
  description: `An agent run calls **claim next** and gets the highest-ranked pickable issue, already claimed and moved to In progress, in one step.

This epic covers runs and heartbeats, the claim itself, hand backs, send-backs and the roster. See ADR 0003.

**Done when** three loops can work one board overnight without ever holding the same issue.`,
};

export const tickets: Issue[] = [
  {
    key: "ASH-13", title: "Runs: start_run, end_run and heartbeats", type: "Story", column: "Done", category: "Done",
    readiness: "Ready for agent", tier: "Standard", prs: [41],
    children: [
      { key: "ASH-31", title: "runs table and migration", type: "Task", column: "Done", category: "Done", readiness: "Ready for agent", tier: "Light" },
      { key: "ASH-32", title: "Stale and dead expiry timers", type: "Task", column: "Done", category: "Done", readiness: "Ready for agent" },
    ],
  },
  {
    key: "ASH-14", title: "claim_next picks and claims in one transaction", type: "Story", column: "In review", category: "In review",
    readiness: "Ready for agent", tier: "Frontier", claim: loop2, prs: [44], needsRework: true,
    children: [
      { key: "ASH-33", title: "Pickable query with rank and tier ordering", type: "Task", column: "Done", category: "Done", readiness: "Ready for agent" },
      { key: "ASH-34", title: "Rework issues come before fresh ones", type: "Task", column: "In review", category: "In review", readiness: "Ready for agent", prs: [44] },
      { key: "ASH-35", title: "Race test: 3 runs claim at once", type: "Task", column: "In progress", category: "In progress", readiness: "Ready for agent", claim: loop2 },
    ],
  },
  {
    key: "ASH-15", title: "Hand back: done, needs a person, gave up", type: "Story", column: "In progress", category: "In progress",
    readiness: "Ready for agent", claim: loop3,
    children: [
      { key: "ASH-36", title: "Done hand-back requires open PRs", type: "Task", column: "In progress", category: "In progress", readiness: "Ready for agent", claim: loop3 },
      { key: "ASH-37", title: "Two send-backs drop readiness", type: "Task", column: "Todo", category: "Todo", readiness: "Ready for agent", tier: "Light" },
    ],
  },
  {
    key: "ASH-16", title: "Roster view", type: "Story", column: "Todo", category: "Todo", readiness: "Needs info", blockedBy: ["ASH-14"],
  },
  { key: "ASH-17", title: "Heartbeat drifts on Windows sleep", type: "Bug", column: "Todo", category: "Todo", readiness: "Ready for human", claim: emil },
  { key: "ASH-18", title: "Spike: SQLite busy_timeout under 3 writers", type: "Spike", column: "Done", category: "Done", readiness: "Ready for agent", tier: "Light" },
  { key: "ASH-19", title: "list-then-claim", type: "Task", column: "Won't do", category: "Canceled", readiness: "Needs triage" },
  { key: "ASH-20", title: "Docs: claim protocol for agent harnesses", type: "Task", column: "Backlog", category: "Backlog", readiness: "Needs triage" },
];

export type Health = "On track" | "At risk" | "Off track";
export type RiskLevel = "Low" | "Medium" | "High";
export type RiskState = "Open" | "Mitigated" | "Accepted" | "Closed";
export type DecisionState = "Proposed" | "Decided" | "Superseded";

interface NoteBase { id: number; author: Actor; date: string; issues: string[] }
export interface Update extends NoteBase { kind: "Update"; health: Health; body: string }
export interface Risk extends NoteBase { kind: "Risk"; title: string; body: string; likelihood: RiskLevel; impact: RiskLevel; mitigation: string; state: RiskState }
export interface Decision extends NoteBase { kind: "Decision"; title: string; decision: string; why: string; alternatives: string; state: DecisionState }
export interface Learning extends NoteBase { kind: "Learning"; title: string; body: string }
export type Note = Update | Risk | Decision | Learning;

export const initialNotes: Note[] = [
  { id: 1, kind: "Update", author: emil, date: "Dec 1", health: "On track", issues: [], body: "Runs and heartbeats landed (ASH-13). Started claim_next. SQLite spike says busy_timeout of 5s is enough for three writers, so no queue needed." },
  { id: 2, kind: "Update", author: loop2, date: "Dec 5", health: "At risk", issues: ["ASH-14", "ASH-35"], body: "claim_next works for one run. The 3-run race test fails about 1 in 40 times: two runs can read the same top issue before either writes. Trying BEGIN IMMEDIATE next. PR #44 got a changes-requested review on the rework ordering; fixing that first." },
  { id: 3, kind: "Risk", author: emil, date: "Nov 30", issues: ["ASH-14"], title: "Two runs claim the same issue", body: "A read-then-write gap lets two runs pick the same top issue.", likelihood: "Medium", impact: "High", mitigation: "Claim inside BEGIN IMMEDIATE; race test with 3 runs in CI.", state: "Open" },
  { id: 4, kind: "Risk", author: loop3, date: "Dec 4", issues: ["ASH-17"], title: "Laptop sleep marks a live run dead", body: "A Windows laptop asleep for 12h+ wakes with its run dead and claim released.", likelihood: "Low", impact: "Medium", mitigation: "Accept for v1: dead after 12h is the owner's choice.", state: "Accepted" },
  { id: 5, kind: "Decision", author: emil, date: "Nov 29", issues: [], title: "Only atomic claim_next in v1", decision: "Agents get work only through claim_next; no list-then-claim.", why: "One call can't race with itself, and the server owns ordering.", alternatives: "list-then-claim (moved to stretch goals)", state: "Decided" },
  { id: 6, kind: "Decision", author: loop2, date: "Dec 5", issues: ["ASH-35"], title: "Use BEGIN IMMEDIATE for the claim", decision: "Wrap pick-and-claim in one BEGIN IMMEDIATE transaction.", why: "Takes the write lock up front, so no second reader slips in.", alternatives: "Optimistic retry on a version column", state: "Proposed" },
  { id: 7, kind: "Learning", author: loop3, date: "Dec 3", issues: ["ASH-18"], title: "node:sqlite needs busy_timeout set per connection", body: "It isn't a database setting. Without it the second writer fails at once with SQLITE_BUSY." },
];

export const kindsInOrder = ["Update", "Risk", "Decision", "Learning"] as const;
export type NoteKind = (typeof kindsInOrder)[number];
export const plural: Record<NoteKind, string> = { Update: "Updates", Risk: "Risks", Decision: "Decisions", Learning: "Learnings" };
