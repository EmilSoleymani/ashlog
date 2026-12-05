# Migration sources: GitHub Issues and Jira Cloud

Researched 2026-12-05 from primary sources. Companion to `github-integration.md`, which covers GitHub auth in more depth.

## Answer

- **GitHub gives us everything Ashlog models, natively.** Issues, sub-issues (100 per parent, 8 levels deep) [3][4], org-level issue types [5], blocked-by/blocking dependencies [6], labels, milestones, assignees, comments [7], and Projects v2 status [8]. REST covers most of it. **Projects v2 is GraphQL-only** [8]. Budget: 5,000 to 12,500 requests/h for REST [9], 5,000 points/h for GraphQL, `first` ≤ 100 [10].
- **Jira Cloud gives us the same model under other names.** Epics are linked through the `parent` field; the old `Epic Link`/`Parent Link` custom fields are deprecated [14]. It also has a 3-level hierarchy (epic, standard, subtask) with more levels on Premium [15], statuses grouped into To do/In progress/Done categories [16], and `Blocks` issue links [17]. Read it with `POST /rest/api/3/search/jql` (`nextPageToken` paging; no exact total) [12][13] using an email + API token sent as Basic auth [18][19]. API-token traffic is not subject to the points quota, only to burst limits [20].
- **Exports are a fallback, not the primary path.** CSV export stops at 10,000 items [21]. XML and Word exports exist [22]. A full site backup includes attachments but can only be taken every 48 h [23]. The skill should use the APIs and offer CSV only when the user can't create a token.
- **Not in Ashlog:** Projects v2 custom fields and iterations, milestones, sprints, Jira workflows/transitions, custom fields, components/versions, worklogs, watchers, reactions, priority, estimates. Turn these into labels or a "source metadata" block in the issue body.

## 1. GitHub Issues

**Auth.** Use a GitHub App installation token or a fine-grained PAT with Issues: read [3][6]. Listing issue types needs the org "Issue Types" read permission (or `read:org`) [5]. Projects v2 needs `read:project` (classic) or an app token [8]. Public repos can be read without auth, but only at 60 requests/h [9].

**What to read**

| Data | Endpoint | Notes |
|---|---|---|
| Issues | `GET /repos/{o}/{r}/issues?state=all&since=` | Pull requests are included. Skip items that have a `pull_request` key [2] |
| Sub-issues | `GET …/issues/{n}/sub_issues`, `GET …/issues/{n}/parent` | Max 100 children, 8 levels deep, can cross repos [3][4] |
| Issue types | `GET /orgs/{org}/issue-types`; GraphQL `Issue.issueType` | Org-level; user-owned repos may have none [5][11] |
| Dependencies | `GET …/dependencies/blocked_by`, `…/blocking` | Writes use the numeric `id`, not the issue number [6] |
| Comments | `GET /repos/{o}/{r}/issues/comments?since=` | One repo-wide stream, cheaper than one call per issue [7] |
| Projects v2 | GraphQL `ProjectV2.items { fieldValues, content }` | Status is a single-select field. Items can be `DraftIssue`s. Items the token can't see come back as `REDACTED` [8] |
| Labels, milestone, assignees | On the issue object; GraphQL `Issue.labels/milestone/assignees` | [2][11] |

GraphQL `Issue` also exposes `blockedBy`, `blocking`, `parent`, `issueType`, `projectItems` [11]. One query can pull 100 issues with their nested fields, which is cheaper than walking REST per issue.

**Limits and pagination.** REST: follow the `link: rel="next"` header, with `per_page` ≤ 100 [1]. Secondary limits: 100 concurrent requests, 900 REST points/min, 2,000 GraphQL points/min [9]. GraphQL: at most 500,000 nodes per query. Queries are killed after 10 s, and a timeout costs extra points [10]. Migration only reads, so the content-creation limit (80/min) [9] matters only when writing back.

## 2. Jira Cloud (REST API v3)

**Auth.** Base64-encode `email:api_token` and send it as `Authorization: Basic …` [18]. Tokens expire after 1 to 365 days (default 1 year). Scoped tokens must call `api.atlassian.com/ex/jira/{cloudId}` instead of `{site}.atlassian.net` [19].

**Rate limits.** The points-based hourly quota (65,000 pts/h) applies to apps, not API tokens. Burst limits still apply: about 100 GET/s per endpoint per tenant. On 429, honour `Retry-After` and read `RateLimit-Reason` [20].

**Search and pagination.** The old `/rest/api/3/search` (with `startAt`) has been removed. Use `/rest/api/3/search/jql` (GET or POST) and pass back `nextPageToken` [12]. Behaviour from the design RFC [13]:
- No exact total. Use `/search/approximate-count` for an estimate.
- Pages can't be fetched in parallel. Tokens expire after 7 days.
- Results are eventually consistent.
- Only `id` is returned by default, so request `fields` explicitly. Unbounded JQL is rejected. Use `project = X ORDER BY key`.
- Comments and changelog inside search results are capped at 20 per issue. Fetch the full sets with `GET /rest/api/3/issue/{key}/comment` (paged with `startAt`/`maxResults`).

**Model** (endpoint paths are from the REST reference [24][25]; those pages render client-side and could not be fetched for re-checking):

- **Hierarchy:** Levels are 1 = Epic, 0 = standard (Story/Task/Bug), −1 = Subtask. Premium can add levels above Epic [15]. Use the standard `parent` field; `Epic Link` (`customfield_10014`) and `Parent Link` are deprecated [14].
- **Issue types:** Custom per project. Read with `GET /rest/api/3/issuetype/project?projectId=` [24].
- **Statuses/workflows:** Each status belongs to one of three categories: To do, In progress or Done [16]. Read with `GET /rest/api/3/statuses/search` and `/rest/api/3/workflows/search`; transitions and conditions have no Ashlog equivalent [24].
- **Links:** Read from `fields.issuelinks`. Each entry has `type.inward`/`type.outward`. The default `Blocks` type has outward text "blocks". Admins can rename or add types, so match on the type name/id, not the wording [17].
- **Sprints:** Read from the Agile API: `GET /rest/agile/1.0/board/{id}/sprint` and `/sprint/{id}/issue` [25]. On issues, the sprint is a custom field.
- **Comments/descriptions:** Stored as Atlassian Document Format (ADF), a JSON format [26]. The importer must convert ADF to Markdown.
- **Attachments:** `fields.attachment[].content` URL, fetched with the same auth [24]. Re-host in Ashlog or keep a link.

**Exports.**
- **CSV:** "all fields" or "current fields", up to 10,000 items per async export. Split larger exports by JQL; the old `tempMax` paging trick was deprecated in March 2026 [21].
- **XML and Word:** XML includes comments, and attachments if enabled. Word export is advised at about 150 items [22].
- **Site backup:** `entities.xml` + attachments, 25 GB data guidance, every 48 h when attachments are included. Excludes automation and apps [23]. It is designed for restoring Jira, so parsing it means reading Jira's internal schema.

## 3. Mapping to Ashlog

| Ashlog | GitHub Issues | Jira Cloud |
|---|---|---|
| Board | Repo, or Project v2 | Project (or board) |
| Issue | Issue (skip PRs) | Issue |
| Type epic/story/task/bug/spike | Issue type (Task/Bug/Feature…); else infer from labels | Issue type; level 1 → epic, subtask → task |
| Parent/child | Sub-issue parent | `parent` field |
| Blocked-by | `blocked_by` dependency | `Blocks` link (inward = blocked by) |
| Status column | Project v2 Status option; else open/closed + `state_reason` | Status (column order from board config; category as fallback) |
| Epic notes | Body of the epic issue | Description of the epic |
| Comments | Issue comments (Markdown) | Comments (ADF → Markdown) |
| Assignee | Assignees (many) | Assignee (one) |
| Labels | Labels | Labels (+ components as labels) |
| Attachments | Inline URLs in Markdown | Attachment resources |
| External ref | `html_url`, `number` | `key`, `self` |

**No Ashlog equivalent:** milestones; Projects v2 custom fields, iterations and views; draft issues; reactions; PR links/timeline; Jira workflows, transitions and resolutions; sprints; custom fields; story points/estimates; priority; components/fix versions; worklogs; watchers; changelog; link types other than "blocks" (relates, duplicates, clones); multiple assignees (GitHub) and reporter. Suggestion: keep these as labels or a fenced metadata block in the issue body, plus a source URL so nothing is silently lost.

## 4. How existing importers handle it

- **Linear (Jira):**
  - Auth: API token + email + host, with an optional JQL filter. Needs Jira project admin.
  - Mapping: epics become Linear *projects*; parent/child becomes sub-issues; statuses best-effort; issue type and components become labels.
  - Custom fields are dropped. Attachments are copied, or left as links when too large.
  - CSV import is a static snapshot [27].
- **Linear (GitHub):** installs a GitHub App. Imports titles, bodies, labels, projects, comments, sub-issues and, optionally, closed issues. Custom fields and created dates are lost. Unmatched users become authors, not assignees [28].
- **Plane (Jira):**
  - Auth: PAT + email + domain.
  - Statuses are matched by name, and the user maps any leftovers. Epics become a plain work-item type.
  - Links: blocks/blocked-by/relates/duplicate are kept; other link types become custom relations.
  - Sprints become cycles, components become modules. Comments and attachments are kept. Every item gets a `JIRA IMPORTED` label.
  - Re-runs update rather than duplicate [29].
  - Plane documents no GitHub *importer*, only a sync integration [30].

**Takeaways for Ashlog skills:**
- Use API-token auth, with JQL/repo scoping.
- Map statuses interactively.
- Tag imported items and store the source key, so re-runs can upsert.
- Report every dropped field.

## Sources

1. https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
2. https://docs.github.com/en/rest/issues/issues
3. https://docs.github.com/en/rest/issues/sub-issues
4. https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues
5. https://docs.github.com/en/rest/orgs/issue-types
6. https://docs.github.com/en/rest/issues/issue-dependencies
7. https://docs.github.com/en/rest/issues/comments
8. https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects
9. https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
10. https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api
11. https://docs.github.com/en/graphql/reference/issues
12. https://confluence.atlassian.com/jirakb/run-jql-search-query-using-jira-cloud-rest-api-1289424308.html
13. https://community.developer.atlassian.com/t/rfc-61-evolving-search-capabilities-addressing-scalability-with-a-new-enhanced-search-api/83027 (Atlassian RFC)
14. https://community.developer.atlassian.com/t/deprecation-of-the-epic-link-parent-link-and-other-related-fields-in-rest-apis-and-webhooks/54048 (Atlassian notice)
15. https://support.atlassian.com/jira-cloud-administration/docs/configure-the-issue-type-hierarchy
16. https://support.atlassian.com/jira-cloud-administration/docs/what-is-a-workflow-status/
17. https://support.atlassian.com/jira-cloud-administration/docs/configure-issue-linking/
18. https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis
19. https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/
20. https://developer.atlassian.com/cloud/jira/platform/rate-limiting
21. https://support.atlassian.com/jira/kb/export-over-10-000-work-items-in-jira-cloud/
22. https://support.atlassian.com/jira-software-cloud/docs/export-search-results/
23. https://support.atlassian.com/jira-cloud-administration/docs/export-issues/
24. https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/ (Issue types, Statuses, Workflows, Issue comments, Issue attachments groups)
25. https://developer.atlassian.com/cloud/jira/software/rest/api-group-sprint
26. https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
27. https://linear.app/docs/jira-to-linear
28. https://linear.app/docs/github-to-linear
29. https://docs.plane.so/importers/jira
30. https://docs.plane.so/importers/github
