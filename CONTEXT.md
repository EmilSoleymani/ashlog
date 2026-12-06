# Ashlog

Ashlog is a self-hosted issue tracker built so that AI agents and people can work the same boards: an agent can always tell which issues it may pick up, and the board shows which agent holds what.

## Language

### Boards and issues

**Board**:
The container that owns a set of issues and defines their columns. Every issue belongs to exactly one board.
_Avoid_: Project, workspace, space

**Board key**:
The short prefix a board's owner chooses (for example `ASH`) that starts every issue key on that board.
_Avoid_: Prefix, project key

**Archived**:
Hidden from normal views but kept, restorable and still linked. The only way to remove an issue or a board.
_Avoid_: Deleted, trashed

**Issue**:
A unit of tracked work on a board, of one ticket type.
_Avoid_: Ticket, task, card, work item

**Issue key**:
The human-readable id of an issue: its board key plus a number, such as `ASH-42`. An issue moved to another board gets a new key; its old keys stay as aliases that still find it.
_Avoid_: Ticket number, id

**Label**:
A free-form tag defined per board and attached to issues.
_Avoid_: Tag, category

**Rank**:
An issue's position in its column. The only measure of priority: higher rank is picked first.
_Avoid_: Priority, order, weight

**Ticket type**:
The kind of an issue: Epic, Story, Task, Bug or Spike. It is a field of the issue, not a label.
_Avoid_: Issue type, kind, label

**Card**:
How an issue appears on the board view. Only a UI term; the thing itself is always an issue.

### Hierarchy

**Epic**:
An issue of ticket type Epic. Always at the top level: it never has a parent.
_Avoid_: Project, initiative, milestone

**Parent / Child**:
An issue's parent is the one issue it belongs under, always on the same board; its children are the issues directly under it.

**Ancestor / Descendant**:
An issue's parent, its parent's parent, and so on; descendants are the reverse.

**Sub-issue**:
A child of a non-epic issue: the third and deepest level (Epic, then issue, then sub-issue).
_Avoid_: Subtask, checklist item

### Workflow

**Column**:
One stage on a board, defined per board and mapped to exactly one status category. The left-to-right order of a board's columns is its intended flow; moving forward means moving to the next column.
_Avoid_: Lane, stage, list

**Status category**:
The fixed meaning behind a column: Backlog, Todo, In progress, In review, Done or Canceled. Agents and the API reason on the category, not the column name.
_Avoid_: State, workflow state

**Status**:
The column an issue is currently in.

**Closed**:
An issue whose status category is Done or Canceled. Any other issue is **open**.

**Blocked by**:
A dependency: an issue cannot sensibly proceed until another issue closes. Separate from parent/child, and may point to an issue on another board.
_Avoid_: Depends on, linked to, waits on

**Blocked**:
Computed, never set: an issue is blocked while any issue it is blocked by is still open. It is not a status or a column.

**Readiness**:
Whether and by whom an open issue can be picked up: Needs triage, Needs info, Ready for agent or Ready for human. Separate from status. A new issue starts at Needs triage.
_Avoid_: Label, triage state

**Pickable**:
An issue an agent may be handed: Ready for agent, open, in a Todo column, not blocked, not claimed, not archived, not an Epic and with no open children.
_Avoid_: Available, eligible, in the queue

**Claim next**:
The one call an agent run makes to get work: the server picks the highest-ranked pickable issue from the boards it names, claims it and moves it to In progress in a single step.
_Avoid_: Next ticket, pop, dequeue

**Hand back**:
How a run ends its claim: done (to In review with its pull request), needs a person (to Needs info or Ready for human) or gave up (a send-back). Always with a summary comment.
_Avoid_: Release, unassign, finish

**Send-back**:
A claim on an issue that ended without the work done: the run gave up, the claim expired, a person released it, or the run ended still holding it. The issue returns to Todo; after two in a row its readiness drops to Needs triage.
_Avoid_: Failure, retry, bounce

### Actors

**Owner**:
The account that owns a board and its issues. A single default account in v1.
_Avoid_: User, tenant

**Actor**:
Whoever makes a change: a person or an agent.

**Person**:
A human actor.
_Avoid_: User, human

**Agent**:
A named, non-human actor with a stable name (such as `night-loop-2`), the harness it runs in and its host. It works through runs.
_Avoid_: Bot, worker, Claude

**Harness**:
The program an agent runs inside, such as Claude Code. Shown with the agent so people can tell systems apart.
_Avoid_: Client, runtime, tool

**Run**:
One execution of an agent, from start to end, with its session link, start time and last heartbeat. An agent's claims belong to its current run.
_Avoid_: Session, job, invocation

**Heartbeat**:
Proof that a run is still alive: any call carrying the run's id, or an explicit heartbeat. A run is **stale** after a board-set quiet time (default 1 hour) and **dead** after a longer one (default 12 hours), which releases its claim.
_Avoid_: Ping, keepalive, lease

**Roster**:
The live list of agents, each with its current run, its state (Working, Idle, Stale or Dead), the issue it holds and its last heartbeat.
_Avoid_: Agent list, dashboard, fleet

**Comment**:
A message on an issue written by an actor.
_Avoid_: Note, reply

**Activity**:
The record of one change to an issue or board, with the actor who made it and when.
_Avoid_: Event, history entry, audit log

**Claim**:
An actor's current hold on an issue, which marks it as being worked, by whom and since when. Replaces an assignee. An agent run holds at most one; a person may hold many, and a person's claim never expires.
_Avoid_: Assignment, assignee, lock

### Epic pages

**Epic notes**:
The four kinds of typed entries that only an epic has: Decision, Risk, Learning and Update.
_Avoid_: Docs, wiki, comments

**Decision**:
An epic note recording a choice made and why.

**Risk**:
An epic note recording something that could go wrong and how it is handled.

**Learning**:
An epic note recording something discovered while doing the work.

**Update**:
An epic note of at most 250 words reporting progress, with a health of On track, At risk or Off track.
_Avoid_: Status update, post, report

**Question**:
An agent's request for a person's decision, attached to an issue. Waiting on a question is not the same as being blocked.
_Avoid_: Blocker, comment
