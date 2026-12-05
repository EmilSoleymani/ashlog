# Prior art: hierarchy, dependencies, swimlanes, epic pages, agent access

Researched 2026-12-05. Footnote numbers point to the Sources list.

## Answer

- **Make an epic an issue with a type, not a separate kind of object.** Plane moved epics into a "work item type" that sits one level above tasks, linked through a Parent field [1]. Jira treats Epic as hierarchy level 1, above stories and subtasks [8]. Ashlog's "type is a field" fits this. Allow exactly two levels (epic, then issue) and reject deeper nesting. GitHub allows 8 levels of nesting [5], and a solo dev doesn't need that.
- **Keep parent/child separate from blocked-by.** Vikunja stores "subtask/parent" as one more relation kind alongside blocking [12]. That mixes containment with ordering. Store `parent_id` as a column and keep blocked-by in its own edge table.
- **Ship only blocked-by/blocks, plus maybe "relates to" and "duplicate".** Plane has 8 relation types, including start/finish-before/after [2]. Kanboard and Vikunja have 6 or more pairs [11][12]. None of the docs we reviewed say they prevent dependency cycles [2][4][12][13]. Ashlog's rule of no cycles, enforced on the server, sets it apart. Return a clear error that names the cycle path.
- **Use Jira's "Epics" swimlane as the model for epic rows.** It gives one horizontal row per parent epic and collects items with no epic in a row at the bottom [9]. Kanboard's swimlanes are a separate, hand-managed entity instead [10]. GitHub Projects can only group by custom fields [6]. Derive the rows from `parent_id` rather than making them their own entity.
- **Copy Linear's project updates, with a word limit.** Each Linear update carries a health status (On track, At risk, Off track) and keeps a history on an Updates tab [15]. Add the same status to Ashlog updates and enforce the 250-word cap on the server. No tracker we reviewed caps update length [15].
- **Decisions, Risks and Learnings tabs are new ground.** Only Backlog.md has first-class "decisions" [3]. Leantime has retrospectives, but as a separate board [16]. A typed log per epic is a real point of difference for Ashlog.
- **MCP design:** follow GitHub's grouped toolsets and read-only mode [17] and Linear's separate `/readonly` endpoint [14]. Copy Backlog.md's read-only "workflow" resources that teach the agent how to use the tracker [3]. Avoid Plane's size, which is 33 tools covering 233 operations [18].
- **Avoid:** features locked behind paid plans (Plane's work item types and project updates aren't on the Free plan [19]), hosted-only MCP servers (Atlassian's needs Atlassian Cloud [20]), and depending on one company for the project's future (Huly's hosted service shut down and its repo is frozen [21]; Focalboard is unmaintained [22]).

## Detail

### Epics and hierarchy

| Tool | Model | Limits / notes |
|---|---|---|
| Plane | An Epic is a work item type at level 1, above Task at level 0. Tasks link to it through Parent and can't contain epics [1]. Sub-items can now cross projects [23]. | Work item types aren't on the Free plan [19]. AGPL-3.0 [24]. |
| Jira | Three levels by default: Epic (1), Story (0), Subtask (-1). Only Premium and Enterprise can add extra levels, and changing the hierarchy breaks parent links and can't be undone [8]. | Cloud. |
| GitHub | Sub-issues, up to 100 per parent and 8 levels deep, can come from other repos [5]. | |
| Linear | Projects group issues. Issues have parent/sub-issues [13][14]. | |
| Vikunja | Parent/subtask is a relation kind [12]. | |
| Kanboard | "is a child of / is a parent of" is a link label that admins can rename [11]. | |
| Backlog.md | Markdown task files in the git repo, with milestones for grouping [3]. | |

**Takeaway.** Every tool converges on "an epic is an issue that has children." Jira shows the cost of a configurable hierarchy: changing it later breaks data [8]. Ashlog should keep a fixed two levels.

### Blocked-by dependencies

- **GitHub** shows a "Blocked" icon on boards and the Issues page. The CLI has `--blocked-by`/`--add-blocked-by`, and there's a REST API for dependencies, announced Aug 2025 [4][7][25]. The docs say nothing about cycles [4].
- **Plane** exposes `blocking`/`blocked_by` plus duplicate, relates_to and four scheduling relations [2].
- **Linear** offers related, blocking and blocked [13].
- **Kanboard and Vikunja** support blocks/is blocked by among many link pairs. Kanboard links work across projects [11][12].
- **Backlog.md** shows what a task "waits on" and what waits on it [3].

**Borrow:** GitHub's "Blocked" badge on cards, which Ashlog can compute from open blockers. Also borrow its symmetric add/remove verbs (`add_blocked_by`, `remove_blocked_by`) for MCP tools.

**Avoid:** scheduling relations from the Gantt world [2]. They don't fit Kanban.

### Board swimlanes and multiple boards

- **Jira** offers six swimlane modes: Stories, Queries (JQL), Assignees, Epics, Spaces, None. Epics mode puts items with no epic in a row at the bottom [9].
- **Kanboard** swimlanes are rows you configure per project. You can collapse them and drag tasks between them. Deleting a swimlane moves its tasks to the default lane [10]. Kanboard is MIT-licensed and "in maintenance mode" [26].
- **GitHub Projects** lets you pick any single-select field as the board's columns and group rows by custom field values [6].
- **Plane** has saved Views, Cycles and Modules [24].

**For Ashlog:** a board is a saved filter plus column definitions mapped to statuses, with optional epic rows. This lets one issue appear on several boards, like GitHub Projects' views over the same issues [6]. Treat Kanboard's behavior of moving tasks to a default lane, rather than deleting them, as the pattern for archiving an epic.

### Project and epic pages

- **Linear** has project updates with a health status, an overview page showing the latest update, and an Updates tab with the history. It can remind the lead and flags "Update Missing" when an update is overdue [15]. Projects also have Documents [15].
- **Plane**: status updates (On Track, At Risk, Off Track) used to be epic-only and now apply to every work item type [1]. Pages (rich-text notes) are on all plans [19].
- **Leantime** (AGPL-3.0) includes goals, milestones, retrospectives, idea boards and wikis in its open-source version, with a JSON-RPC API [16].
- **Backlog.md** has `backlog decision list` and searches across tasks, docs and decisions [3].

**Borrow:** Linear's health status plus Updates history, and its staleness signal, which Ashlog can show to Claude as "update overdue."

**Different:** structured Decisions, Risks and Learnings as typed entries on the epic, which the agent can query, rather than free-form docs.

### Agent (MCP) access

| Tool | MCP | Notes |
|---|---|---|
| GitHub | Official server, remote (`api.githubcopilot.com/mcp/`) or local via Docker. Grouped toolsets (`issues`, `projects`), with `issue_read`, `issue_write` and `sub_issue_write`. Has `--read-only`. The Projects toolset is off by default [17]. | Projects tools added Oct 2025 and Jan 2026 [27][28]. |
| Linear | Remote at `mcp.linear.app/mcp` over Streamable HTTP with OAuth 2.1 or an API key. Also a `/readonly` endpoint and team scoping. Covers issues, projects and comments [14]. | Closed source, SaaS. |
| Plane | `plane-mcp-server` (MIT), stdio or HTTP, can point at a self-hosted instance through `PLANE_BASE_URL`. 33 tools covering 233 operations. The older Node package is deprecated [18]. | |
| Jira | Atlassian Rovo MCP at `mcp.atlassian.com/v2/mcp`, Cloud only. Tool groups `read_jira`, `write_jira` and `search_jira`; delete and manage need an admin to enable [20]. | |
| Backlog.md | Built-in `backlog mcp start` plus read-only workflow resources (`backlog://workflow/overview`). MIT [3]. | npm latest is 1.57.4, published 2026-11-22 [29]. Actively maintained. |
| Vikunja, Kanboard, Leantime, Huly | No official MCP found in the docs we reviewed. They offer REST or JSON-RPC APIs [11][16][21]. | |

**Lessons.**
- Keep a small, task-shaped tool set. GitHub moved to default toolsets to cut resource use [17].
- Offer a read-only mode.
- Include server instructions and workflow resources so the agent knows the conventions [3][27].
- Make the MCP tools and the HTTP/OpenAPI API thin wrappers over the same service layer.

### Maintenance status (as of Dec 2026)

- **Plane:** active, with a changelog through 2026 [23].
- **Kanboard:** maintenance mode [26].
- **Focalboard:** "currently not maintained" [22].
- **Huly:** hosted service shut down, repo frozen, development moved to Platform-Collective [21].
- **Backlog.md:** active [29].
- **Leantime and Vikunja:** docs are online. We couldn't check repo activity because GitHub API access was unavailable during this research.

## Where Ashlog is genuinely different

1. **Built for a single SQLite file, solo use and self-hosting, under MIT.**
   - Backlog.md is the closest match, but it stores Markdown files in a git repo with no server [3].
   - Plane and Leantime are AGPL and built for teams [16][24].
2. **Enforced acyclic blocked-by graph.** No other tool documents this [2][4][12][13].
3. **Epic rows as the default board layout.** Jira has these, but you have to configure them [9].
4. **Epic page with typed Decisions, Risks, Learnings and Updates, capped at 250 words.** Ashlog would combine Linear's updates [15] with a decision log like Backlog.md's [3], built for an agent to read back.
5. **MCP as a first-class interface on a self-hosted tool, with no paid tier.** Others are hosted-only [14][20] or tie key features to paid plans [19].

## Sources

1. Plane, Epics: https://docs.plane.so/core-concepts/issues/epics
2. Plane API, Work item relations: https://developers.plane.so/api-reference/work-item-relations/overview
3. Backlog.md repo: https://github.com/MrLesk/Backlog.md
4. GitHub Docs, Creating issue dependencies: https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-issue-dependencies
5. GitHub Docs, Adding sub-issues: https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues
6. GitHub Docs, Customizing the board layout: https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout
7. GitHub changelog, Dependencies on issues (2025-08-21): https://github.blog/changelog/2025-08-21-dependencies-on-issues/
8. Atlassian, Configure the work type hierarchy: https://support.atlassian.com/jira-cloud-administration/docs/configure-the-issue-type-hierarchy
9. Atlassian, Configure swimlanes: https://support.atlassian.com/jira-software-cloud/docs/configure-swimlanes
10. Kanboard, Swimlanes: https://docs.kanboard.org/v1/user/swimlanes
11. Kanboard, Tasks (internal links): https://docs.kanboard.org/v1/user/tasks/
12. Vikunja, Task Relations: https://vikunja.io/help/task-relations/
13. Linear, Issue relations: https://linear.app/docs/issue-relations
14. Linear, MCP server: https://linear.app/docs/mcp
15. Linear, Project updates: https://linear.app/docs/project-updates
16. Leantime repo: https://github.com/leantime/leantime
17. GitHub MCP Server: https://github.com/mcp/github/github-mcp-server
18. Plane MCP server: https://github.com/makeplane/plane-mcp-server
19. Plane pricing: https://plane.so/pricing.md
20. Atlassian MCP server: https://github.com/atlassian/atlassian-mcp-server
21. Huly platform README: https://raw.githubusercontent.com/hcengineering/platform/develop/README.md
22. Focalboard README: https://cdn.jsdelivr.net/gh/mattermost-community/focalboard@main/README.md
23. Plane changelog 2026-03-31: https://plane.so/changelog/2026-03-31-vote-on-work-items-link-sub-work-items-across-projects
24. Plane repo: https://github.com/makeplane/plane
25. GitHub REST, Issue dependencies: https://docs.github.com/en/rest/issues/issue-dependencies
26. Kanboard repo: https://github.com/kanboard/kanboard
27. GitHub changelog, MCP server instructions (2025-10-29): https://github.blog/changelog/2025-10-29-github-mcp-server-now-comes-with-server-instructions-better-tools-and-more
28. GitHub changelog, MCP Projects tools (2026-01-28): https://github.blog/changelog/2026-01-28-github-mcp-server-new-projects-tools-oauth-scope-filtering-and-new-features/
29. npm registry, backlog.md: https://registry.npmjs.org/backlog.md
