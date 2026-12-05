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
Whether and by whom an open issue can be picked up: Needs triage, Needs info, Ready for agent or Ready for human. Separate from status.
_Avoid_: Label, triage state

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
A named, non-human actor, such as one agent loop on one machine.
_Avoid_: Bot, worker, Claude

**Comment**:
A message on an issue written by an actor.
_Avoid_: Note, reply

**Activity**:
The record of one change to an issue or board, with the actor who made it and when.
_Avoid_: Event, history entry, audit log

**Claim**:
An actor's current hold on an issue, which marks it as being worked and by whom. Replaces an assignee.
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
