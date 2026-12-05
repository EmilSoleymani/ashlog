# GitHub integration for a self-hosted Ashlog

Researched 2026-12-05 from primary sources.

## Answer

**For v1, register a GitHub App per install using the manifest flow, and sync by polling with conditional requests. Webhooks are an optional speed-up for installs that are reachable from the internet.**

- A **GitHub App** is GitHub's recommended integration type. It gives fine-grained permissions, per-repo installation, 1-hour installation tokens, a bot identity, and a rate limit that grows with the installation ([1]). The **manifest flow** cuts setup to roughly two clicks and returns the app ID, private key and webhook secret automatically ([2]). The webhook can be left inactive, so no public URL is needed ([2], [6]).
- **Polling with ETags** is the default sync method. A `304 Not Modified` response does not count against the primary rate limit ([4]), and the app's budget is 5,000 to 12,500 requests per hour ([5]). That is enough to poll a handful of repos every 30 to 60 seconds.
- **Fine-grained PAT** is the fallback for people who will not register an app. It has one big gap: fine-grained PATs cannot call the Checks API ([8]), so GitHub Actions CI state would be missing. Only commit statuses would show.
- **Linking tickets to PRs**: parse Ashlog ticket IDs (for example `ASH-123`) from the branch name, PR title and PR body, the way Linear, Plane and Jira do ([12], [13], [14]). Separately, read GitHub's own closing-keyword and Development-sidebar links via GraphQL ([10], [11]).
- **Agent attribution**: use the PR author's `user.type`/`[bot]` login, plus an Ashlog convention in the PR body or branch. Ashlog's MCP server writes that marker when an agent opens a PR (design proposal).

## 1. Auth options

| | GitHub App | OAuth App | Fine-grained PAT |
|---|---|---|---|
| Permissions | Fine-grained, per repo ([1]) | Broad scopes such as `repo` ([1]) | Fine-grained, chosen repos ([8]) |
| Token | Installation token, expires after 1 h ([1]) | Long-lived by default ([1]) | User-set expiry; orgs can require approval ([8]) |
| Identity | `app[bot]`, keeps working if the installer leaves ([1]) | Acts as the user ([1]) | Acts as the user |
| Rate limit | 5,000 to 12,500/h, 15,000 on Enterprise Cloud ([5]) | User's 5,000/h ([1]) | User's 5,000/h ([5]) |
| Webhooks | One app-wide webhook ([1]) | Must be set up per repo or org ([1]) | Must be set up per repo, by hand |
| Checks API | Read, and write (create check runs) ([7]) | Read only ([7]) | **Not supported** ([8]) |

**GitHub App setup (manifest flow)** ([2]):
1. Ashlog's UI POSTs a form to `github.com/settings/apps/new` (or the org equivalent) carrying a JSON `manifest`: name, `url`, `redirect_url`, `default_permissions`, `default_events`, and optionally `hook_attributes` with `active: false`.
2. The user clicks "Create GitHub App". GitHub then redirects to `redirect_url` with a `code`.
3. Ashlog calls `POST /app-manifests/{code}/conversions` and gets back `id`, `pem` and `webhook_secret`. All steps must finish within one hour.
4. The user installs the app on the repos they choose. Ashlog signs a JWT with the key and exchanges it for installation tokens.

The redirect happens in the user's browser, so a LAN or localhost `redirect_url` should work, but the docs state no requirement either way ([2]): test early. Self-hosted Plane instead has admins create the App by hand, paste ID and key into `.env`, and expose a public webhook URL ([15]).

**OAuth App** needs a registered callback URL, but loopback redirects such as `127.0.0.1` are supported, with any port ([3]). **Device flow** needs no callback and no client secret. The app requests a `user_code`, the user enters it at `github.com/login/device`, and the app polls for the token. Device flow must be enabled in the app's settings ([3]). It suits a later "act as me" feature; v1 does not need it. OAuth Apps are not recommended here: they only get broad scopes and have no Checks write ([1], [7]).

**Fine-grained PAT**: the user creates the token in settings, picks one owner and the repos, and grants permissions. GitHub itself recommends a GitHub App "for long-lived integrations" ([8]).

**Public URL needed?** A webhook receiver needs one. Polling, the manifest redirect, loopback OAuth and device flow do not.

## 2. Receiving events without a public URL

- **Polling (default).** GitHub prefers webhooks but documents how to poll: fixed intervals, honor `x-poll-interval`, and send back `etag`/`last-modified` ([4]). Only a `304` saves quota ([4]). Most REST GETs cost 1 secondary-limit "point", with 900 points per minute ([5]). Suggested loop per repo: `GET /repos/{o}/{r}/pulls?state=open` with `If-None-Match`; for PRs whose `head.sha` or `updated_at` changed, fetch reviews, check runs and combined status; `?state=closed&sort=updated` catches merges.
- **Webhooks via a tunnel (optional).** A GitHub App can have its webhook turned off entirely, with no URL required ([6]). If the user has a tunnel, Ashlog can switch it on. Cloudflare Tunnel's `cloudflared` opens outbound-only connections, so no public IP is needed ([16]). GitHub also mentions ngrok and localtunnel ([6]).
- **smee.io** is for development only. GitHub says "Never use Smee for an application in production", and anyone with the channel URL can read the payloads ([6]).
- **Even with webhooks, keep polling.** GitHub "does not automatically redeliver failed deliveries" ([9]), and a home server will sometimes be offline. Keep a slow reconcile poll running, or replay missed events from the app's delivery-list and redeliver endpoints ([9]).
- Useful events: `pull_request`, `pull_request_review`, `check_run`, `check_suite`, `status`, `push`. `check_*` events require Checks read ([17]).

## 3. APIs and permissions

| Need | Endpoint | App permission |
|---|---|---|
| PRs in flight | `GET /repos/{o}/{r}/pulls`, `GET .../pulls/{n}` (`draft`, `mergeable`, `head.ref`, `requested_reviewers`) | Pull requests: read ([18]) |
| Reviews | `GET .../pulls/{n}/reviews` (APPROVED, CHANGES_REQUESTED, ...) | Pull requests: read ([19]) |
| CI (Actions, modern CI) | `GET .../commits/{ref}/check-runs` | Checks: read ([7]) |
| CI (legacy statuses) | `GET .../commits/{ref}/status` | Commit statuses: read ([20]) |
| Branches | `GET .../branches` | Metadata/Contents: read |
| Linked issues and cross-refs | `GET .../issues/{n}/timeline` (`connected`, `cross-referenced` events) | Issues or Pull requests: read ([21], [22]) |
| GitHub's closing links | GraphQL `PullRequest.closingIssuesReferences` / `Issue.closedByPullRequestsReferences` | Issues + Pull requests: read ([11]) |

- **Read-only v1 set**: Metadata, Pull requests, Checks, Commit statuses and Issues, all read.
- **Optional write set**:
  - Pull requests: write, to create PRs or comment back-links (Plane requests Issues and PRs read/write, [15]).
  - Commit statuses: write, to post an "Ashlog ticket linked" status ([20]).
  - Checks: write. Only GitHub Apps can create check runs ([7]).

## 4. Linking a ticket to a PR

1. **GitHub closing keywords** (`fixes`/`closes`/`resolves #N`) work only for GitHub issues, and only when the PR targets the default branch. They can also appear in commits, but a commit-based closure does not show the PR as linked ([10]).
2. **The GitHub Development sidebar** links PRs or branches manually, up to 10 issues per PR ([10]). These links surface as `connected` timeline events ([22]).
3. **Branch names and PR title/body.** This is how every comparable tracker links to its own (non-GitHub) tickets:
   - Linear matches its ID in the branch, title or description. Magic words set the behavior: closing words, `refs`, and `skip` ([12]).
   - Plane matches the identifier in the title, description, branch or commit, but `[WEB-344]` in brackets is required to trigger state changes ([13]).
   - Jira matches the key in the branch name, commit message or PR title, and the key must be uppercase ([14]).
4. **Ashlog-native link.** When an agent opens a PR through Ashlog's MCP server, Ashlog writes the ticket ID into the branch (`ash-123-slug`) and the body (`Fixes ASH-123`) and stores the link directly. This is a design proposal.

## 5. How comparable trackers do it

- **Linear**: workspace install plus optional personal connections for attribution. Per-team automations move issues on draft, open, review requested, ready-for-merge and merged; with several PRs, the issue moves when the last one does. The issue shows reviewer avatars and states, preview links and linked PRs. CI is not explicitly displayed; a failing check only blocks "ready for merge" ([12]).
- **Plane**: GitHub App per workspace. PR events (draft, opened, review requested, approved, merged, closed) map to states, optionally never moving backwards. A "Development" section lists branches, PRs and commits; Plane comments back-links on the PR and can sync issues both ways ([13]).
- **Jira**: a "Development" panel lists branches, commits and PRs; board cards show development icons, including deployments ([14]).

## Recommendation for v1

1. **Auth**: a GitHub App created via the manifest flow from Ashlog's settings page, with the webhook inactive. Request the read-only permissions above. Store the PEM encrypted in SQLite. Offer a fine-grained PAT as an advanced fallback, and warn that Actions check runs will not appear in that mode ([8]).
2. **Sync**: an ETag poller (default 60 s for open PRs, slower for closed), plus an optional webhook mode for users who supply a tunnel or public URL. Run a reconcile poll in every mode.
3. **Display per PR**: draft/open/merged, mergeable, review decision from the latest review per reviewer, CI rollup combining check runs and statuses, linked tickets, and the agent.
4. **Linking**: regex for the ticket ID in branch, title and body; GraphQL closing references; manual link in the UI and MCP. A PR may link to many tickets, and a ticket to many PRs.
5. **Agent attribution**: the author's `type == "Bot"` or `[bot]` login, plus an Ashlog-written marker in the PR body and branch. Map this to Ashlog's agent registry.
6. **Defer**: write-back (comments, statuses, check runs), device-flow user identity, and issue sync.

## Sources

1. [Differences between GitHub Apps and OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/differences-between-github-apps-and-oauth-apps)
2. [Registering a GitHub App from a manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
3. [Authorizing OAuth apps (web and device flow)](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
4. [Best practices for using the REST API](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
5. [Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
6. [Using webhooks with GitHub Apps](https://docs.github.com/en/enterprise-server@3.22/apps/creating-github-apps/registering-a-github-app/using-webhooks-with-github-apps)
7. [REST check runs](https://docs.github.com/en/rest/checks/runs)
8. [Managing personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
9. [Handling failed webhook deliveries](https://docs.github.com/webhooks/using-webhooks/handling-failed-webhook-deliveries)
10. [Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue)
11. [GraphQL issues reference](https://docs.github.com/graphql/reference/issues)
12. [Linear GitHub docs](https://linear.app/docs/github)
13. [Plane GitHub integration](https://docs.plane.so/integrations/github)
14. [Jira: reference work items in development work](https://support.atlassian.com/jira-software-cloud/docs/reference-issues-in-your-development-work)
15. [Plane self-hosting GitHub setup](https://developers.plane.so/self-hosting/govern/integrations/github)
16. [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/)
17. [Webhook events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads)
18. [REST pulls](https://docs.github.com/en/rest/pulls/pulls)
19. [REST pull reviews](https://docs.github.com/en/rest/pulls/reviews)
20. [REST commit statuses](https://docs.github.com/en/rest/commits/statuses)
21. [REST issue timeline](https://docs.github.com/en/rest/issues/timeline)
22. [Issue event types](https://docs.github.com/en/enterprise-server@3.23/rest/using-the-rest-api/issue-event-types)

[1]: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/differences-between-github-apps-and-oauth-apps
[2]: https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest
[3]: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
[4]: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
[5]: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
[6]: https://docs.github.com/en/enterprise-server@3.22/apps/creating-github-apps/registering-a-github-app/using-webhooks-with-github-apps
[7]: https://docs.github.com/en/rest/checks/runs
[8]: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
[9]: https://docs.github.com/webhooks/using-webhooks/handling-failed-webhook-deliveries
[10]: https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
[11]: https://docs.github.com/graphql/reference/issues
[12]: https://linear.app/docs/github
[13]: https://docs.plane.so/integrations/github
[14]: https://support.atlassian.com/jira-software-cloud/docs/reference-issues-in-your-development-work
[15]: https://developers.plane.so/self-hosting/govern/integrations/github
[16]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
[17]: https://docs.github.com/en/webhooks/webhook-events-and-payloads
[18]: https://docs.github.com/en/rest/pulls/pulls
[19]: https://docs.github.com/en/rest/pulls/reviews
[20]: https://docs.github.com/en/rest/commits/statuses
[21]: https://docs.github.com/en/rest/issues/timeline
[22]: https://docs.github.com/en/enterprise-server@3.23/rest/using-the-rest-api/issue-event-types
