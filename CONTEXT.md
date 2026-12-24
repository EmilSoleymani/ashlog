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
A unit of tracked work on a board, of one ticket type. A new issue starts at the bottom of the board's first Backlog column, or its first Todo column when it has none, unless the caller names a column.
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
An issue an agent may be handed: Ready for agent, open, not blocked, not claimed, not archived, not an Epic, with no open children, and either in a Todo column or in an In review column while it needs rework.
_Avoid_: Available, eligible, in the queue

**Claim next**:
The one call an agent run makes to get work: the server picks the highest-ranked pickable issue from the boards it names, claims it and moves it to In progress in a single step. Issues that need rework always come before fresh ones. A run may name one or more model tiers, and then only issues of those tiers are considered; with more than one, higher tiers come first (Frontier, then Standard, then Light), after rework and before rank. The run gets the issue's repos with it, any comments made since its last done hand-back (marked as new, to read and consider), and for rework its linked pull requests and the review. Only agent runs claim next; a person picks an issue with **claim issue**.
_Avoid_: Next ticket, pop, dequeue

**Hand back**:
How a run ends its claim: done (to In review, listing every pull request it opened for the issue; only once all of them are open), needs a person (with questions, to Needs info; or, when the work itself needs a person, to Ready for human) or gave up (a send-back). Always with a summary comment. Needing a person is not a send-back.
_Avoid_: Release, unassign, finish

**Model tier**:
The class of model an issue recommends for its work: Frontier, Standard or Light, the same on every board. Only a recommendation for agent loops; Ashlog never checks which model a run uses. An issue without its own tier takes its parent's, and the board's default tier (Standard unless changed) applies when the whole chain sets none. People may set it on any issue; agents only on the sub-issues they create under the issue they hold.
_Avoid_: Model, requested model, difficulty, effort, size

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
One execution of an agent, from `start_run` (which gives it a server-made run id) to `end_run`, with its session link, start time, last heartbeat and, if it says, the model it runs (free text, shown only). An agent's claims belong to its current run.
_Avoid_: Session, job, invocation

**Heartbeat**:
Proof that a run is still alive: any call carrying the run's id, or an explicit heartbeat. A run is **stale** after a board-set quiet time (default 1 hour) and **dead** after a longer one (default 12 hours), which releases its claim.
_Avoid_: Ping, keepalive, lease

**Roster**:
The live list of agents, each with its current run, its state (Working, Idle, Stale or Dead), the issue it holds and its last heartbeat.
_Avoid_: Agent list, dashboard, fleet

**Comment**:
A message on an issue written by an actor. An agent's comment also records its run and session link. Agents may comment on any issue, even ones they may not change.
_Avoid_: Note, reply

**Activity**:
The record of one change to an issue or board, with the actor who made it and when.
_Avoid_: Event, history entry, audit log

**Claim**:
An actor's current hold on an issue, which marks it as being worked, by whom and since when. Replaces an assignee. An agent run holds at most one; a person may hold many, and a person's claim never expires.

**Held issue**:
The issue an agent run currently claims. An agent may change only its held issue, the sub-issues it creates under it, blocked-by links that involve it and epic notes on its epic; everything else is read-only to it apart from comments.
_Avoid_: Owned issue, current ticket
_Avoid_: Assignment, assignee, lock

### Epic pages

**Epic page**:
An epic's own page: laid out like any issue (title, description, details), followed by one section with five views: Tickets (its children as a tree), Updates, Risks, Decisions and Learnings.

**Epic progress**:
The share of an epic's children that are Done, shown as a bar split by status category. It counts only the epic's direct children, never sub-issues, and leaves canceled children out.
_Avoid_: Completion, percent complete

**Epic notes**:
The four kinds of typed entries that only an epic has: Decision, Risk, Learning and Update. Every note records its author (a person, or an agent with its run) and when, and may list related issues.
_Avoid_: Docs, wiki, comments

**Decision**:
An epic note recording a choice made: a title, what was decided, why, the alternatives rejected (optional) and a state of Proposed, Decided or Superseded.

**Risk**:
An epic note recording something that could go wrong and how it is handled: a title, what could go wrong, a likelihood and an impact (each Low, Medium or High), the mitigation and a state of Open, Mitigated, Accepted or Closed.

**Learning**:
An epic note recording something discovered while doing the work: a title and Markdown text.

**Update**:
An epic note of at most 250 words reporting progress, with a health of On track, At risk or Off track.
_Avoid_: Status update, post, report

**Question**:
A request for a person's decision, attached to one issue: the question, two to four options (each a label and what happens if picked), one recommended option with a reason, and Markdown context. An agent asks only on the issue its run holds, as part of a needs-a-person hand-back, and may ask any number at once; a person may ask on any issue. While any question on an issue is open, its readiness is Needs info. Waiting on a question is not the same as being blocked.
_Avoid_: Blocker, comment

**Answer**:
A person's response to a question: one of its options or free text, stored on the question and shown on the issue as a comment by that person. When the last open question on an issue is answered, its readiness returns to Ready for agent unless the person picks another. Claim next hands the answered questions to whichever run picks the issue up next.
_Avoid_: Reply, resolution

**Withdrawn**:
A question a person closed without answering, with a reason. The issue's readiness drops to Needs triage. Questions never expire.

**Question queue**:
The one place listing every open question across boards, ordered by how many open issues wait behind its issue (directly or further down the blocked-by chain), then oldest first, then rank.
_Avoid_: Inbox, blocked-on-human list

### Notifications

**Notification channel**:
One destination on a board (a generic webhook, a Discord webhook or a Telegram chat) and the events it receives: new questions, run stale, run dead, GitHub connection failing, CI failure reported, auto-merge paused, auto-merged. A board may have any number. Only people set them up.
_Avoid_: Integration, hook, subscription

**Channel secret**:
A webhook URL or bot token of a notification channel. Stored encrypted, never shown again after saving, only replaced; or an `env:ASHLOG_SECRET_*` reference to an environment variable.
_Avoid_: Credential, token

### GitHub

**GitHub connection**:
One link between Ashlog and one GitHub account or organization: a private GitHub App created from Ashlog, or a personal access token. An install may have any number. Only people set them up.
_Avoid_: Integration, installation, account

**Write-back**:
What Ashlog writes to GitHub through a connection: a back-link comment on a linked pull request, and an "Ashlog: ASH-42" commit status on its head. Each has its own toggle per connection, off by default; everything else stays read-only.
_Avoid_: Sync, push, GitHub posting

**Watched repo**:
A repository, reachable through one of the install's GitHub connections, that a board follows. A board may watch any number and a repo may be watched by several boards. One of a board's watched repos is its **default repo**.
_Avoid_: Linked repo, connected repo

**Repos**:
The list of watched repos an issue's work happens in, zero or more. Children inherit their parent's list unless they set their own; the board's default repo applies when the whole chain is empty. Claim next hands it to the run, and the agent decides which of them need changes.
_Avoid_: Repository field, target repo

**Linked pull request**:
A GitHub pull request tied to an issue: by the issue key in its branch name, title or body, by a run's done hand-back, or by hand. An issue may have many and a pull request may link many issues. An automatic link a person removes stays removed.
_Avoid_: Attached PR, related PR

**Done on merge**:
A per-board setting, on by default: an issue in an In review column moves to the board's first Done column once every linked pull request is closed and at least one was merged. It never fires from another column, nor while a run holds the claim, and the move shows as GitHub's.
_Avoid_: Auto-close, auto-done, Auto-merge (that merges pull requests)

**Needs rework**:
Computed, never set: an issue needs rework while the latest changes-requested review on any of its open linked pull requests is newer than its last done hand-back. Such an issue stays in its In review column and is pickable there.
_Avoid_: Changes requested (GitHub's term for the review itself), reopened, rejected

**PRs in flight**:
The view of every open pull request on watched repos, grouped by the agent behind it, with an Unlinked group for pull requests tied to no issue.
_Avoid_: PR dashboard, development view

**CI reporting**:
A per-board setting on a watched repo, off by default and on for at most one board per repo, that makes Ashlog watch the repo's checks and statuses on the default branch and tags and file failures as CI failure issues. Ashlog pulls failures through the GitHub connection; CI never pushes to Ashlog.
_Avoid_: CI integration, build hook, pipeline webhook

**CI failure issue**:
A Bug that Ashlog files, as the actor "GitHub", when a workflow or status context fails on a repo with CI reporting on: one open issue per repo, branch or tag, and workflow, labelled `ci-failure`, at Needs triage, holding facts and links but never log text. Later failing commits add comments; going green adds a comment and never closes it.
_Avoid_: Build failure ticket, alert, incident

**Auto-merge**:
An experimental per-board setting, off by default and a stretch goal after v1, under which Ashlog itself approves and merges an agent's pull request when one of the board's auto-merge rules matches. Agents never merge. It starts in shadow mode, and a Pause button, the `ASHLOG_AUTO_MERGE=off` environment variable or a red default branch after an auto-merge stops it.
_Avoid_: Agent merge, self-merge, GitHub auto-merge (GitHub's own feature)

**Auto-merge rule**:
One named set of conditions on a board (model tier, repo, labels, changed paths, ticket type, issue level, pull request size), all of which must hold. Up to 10 per board; any one match qualifies. Label, tier and type count only when a person set them. The fixed checks (green CI, no rework, single pull request and so on) always apply on top.
_Avoid_: Criteria, policy, merge condition

**Shadow mode**:
The state in which auto-merge only logs "would merge" decisions to the auto-merge audit and merges nothing. Every board, new or edited rule, and repo without the required ruleset starts or stays there until a person goes live.
_Avoid_: Dry run, test mode, preview

**Merger App**:
The recommended way to give auto-merge its write rights: a second private GitHub App per connection with only Contents and Pull requests write, installed on the repos picked for auto-merge, so the connection's own App stays read-only.
_Avoid_: Write app, bot account

### Access

**API token**:
The secret an HTTP, MCP or CLI caller sends to Ashlog, either a person token or an agent token. Named, made only in the UI or HTTP API, shown once, stored hashed, revocable, with a required expiry (90 days by default, at most 1 year, or never behind a red warning).
_Avoid_: Key, password, API key

**Person token**:
An API token that acts as the person who made it, for example Claude in a chat working for them. It may be read-only. It needs no run.
_Avoid_: User token, admin token

**Agent token**:
An API token that belongs to exactly one agent. Every call made with it must carry a run of that agent.
_Avoid_: Bot token, service token

**Browser session**:
What signs a person in to the web UI: an HttpOnly cookie made from the one-time setup code or a person token, acting through that token. It is read-only when the token is, and ends on sign-out, after 30 days, or when its token is revoked or expires (ADR 0019).
_Avoid_: Login, session (alone: that reads as a run)

**Workflow tool**:
One of the MCP tools Ashlog offers, each shaped around a step of work (such as claim next, hand back or create issues) rather than one per endpoint. Each is backed by the HTTP API, and a caller is shown only the tools its token may use.
_Avoid_: Endpoint, command, function

### Imports

**Importer**:
The `ashlog import` command that copies issues from GitHub Issues or Jira Cloud into Ashlog. It reads the source on the person's machine with a token that never reaches Ashlog. The migration skills drive it; they never copy issues themselves.
_Avoid_: Migrator, sync, connector

**Import plan**:
The file the importer writes before anything changes: the issues to create, an editable mapping (statuses to columns, types, readiness, closed issues) and any new board. Applying it is the only way an import writes to Ashlog, so the preview is exactly what lands.
_Avoid_: Dry run file, export, manifest

**Import**:
One applied import plan, recorded with who ran it, when, the source, its counts and its report. Archiving an import archives every issue it created.
_Avoid_: Migration, job, batch

**Part**:
A slice of an import plan, at most 2,000 issues by default, applied as one all-or-nothing step. An import may have any number; a failed part leaves the earlier ones in place and the next apply carries on from it.
_Avoid_: Batch, chunk, page

**Source ref**:
Where an imported issue came from: the system, repo or site, number or key, and URL. Unique per board and searchable. Re-runs use it to create only what is missing, and links between imports resolve through it. It is not an issue key alias.
_Avoid_: External id, origin, legacy key

### Building Ashlog

Terms for how Ashlog itself is built, used in tickets and the agent protocol for this repo.

**Core**:
The one in-process module that holds every rule (claims, readiness, the held-issue limit, error codes). HTTP routes and MCP workflow tools both call it; neither holds rules of its own.
_Avoid_: Service layer, backend, business logic

**Proof spec**:
A Playwright spec under `proof/` that walks a UI change with screenshots and video on. CI runs it on the pull request when the run asks for it, and posts the result there; every UI change adds or updates one.
_Avoid_: Demo test, screenshot test, visual test

**CI run**:
A GitHub Actions workflow run on Ashlog's own repo. A **PR run** is the fast Linux set on a pull request; a **main run** repeats it and adds the Windows and macOS matrix after a merge.
_Avoid_: Build, pipeline, check

**Build task**:
A Claude-managed scheduled task that builds Ashlog: each run takes one `ready-for-agent` GitHub issue carrying its model label, builds it and opens a pull request for the owner. Ashlog's own tickets never live in Ashlog.
_Avoid_: Loop, overnight run, routine, bot

**Model label**:
The GitHub label (`model:opus`, `model:sonnet`, `model:haiku`) that says which build task may take a ticket on Ashlog's own repo; unlabelled means Sonnet. It plays the role a model tier plays inside Ashlog.
_Avoid_: Tier label, model tier (on this repo)

**Auto-merge label**:
The GitHub label `auto-merge` on one of Ashlog's own tickets, set only when the owner says so: the build task run merges its own pull request once `scripts/auto-merge.ts` allows it. Unrelated to the product's Auto-merge.
_Avoid_: Auto-merge rule, auto-merge setting (on this repo)

**Task log**:
The pinned GitHub issue where one build task's runs record what they did. Runs read it to decide whether to pause.
_Avoid_: Loop log, run log, progress file
