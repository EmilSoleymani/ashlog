# Auto-merge rules use only values a person set, start in shadow mode and pause when the default branch goes red

**Auto-merge** (ADR 0017) is per board, off by default and marked **experimental**. Turning it on happens only in the UI or the HTTP API, never through MCP (ADR 0010). It shows the experimental warning and asks the person to type the board key.

**Rules.** A board has up to 10 named **auto-merge rules**. A pull request qualifies when any one rule matches, and a rule matches when all of its conditions hold. Conditions: model tier (ADR 0008), repo, labels (has any of, has none of), changed file paths (allow and deny globs), ticket type, issue level (epics never qualify) and pull request size (maximum lines changed). Paths and size come from the pull request's diff at merge time, never from what the agent reports.

**Only values a person set count.** Agents may set labels on the issue they hold, and tier and type on sub-issues they create (ADR 0003, 0008, 0010), so an agent could otherwise label itself into a rule. A label, tier or type condition counts only when a person set that value, or it was inherited from one a person set. Issues an agent created never qualify until a person marks them Ready for agent again.

**The fixed checks** apply to every rule and cannot be turned off. Every check run and commit status is green, and there is at least one. The issue does not need rework (ADR 0007), and no changes-requested review is open. The pull request has no merge conflicts, is not a draft and targets an allowed branch. The issue was handed back done by a run, not a person's own work. The pull request links only issues on this board. The issue has exactly one linked pull request, because GitHub cannot merge across repos at once and a half-merged change is the worst failure this feature could cause. Auto-merging issues with several pull requests is a stretch goal.

**Waiting period.** Once everything qualifies, Ashlog waits a per-board time, 15 minutes by default. Zero is allowed but shows a warning. The card shows a countdown with a **Hold** button, and any new push restarts the wait. Before merging, Ashlog fetches fresh state, skipping the ETag cache, and checks everything again.

**Shadow mode.** Turning auto-merge on always starts the board in shadow mode: Ashlog logs "would merge" decisions and merges nothing. Going live is a separate step. New and edited rules start in shadow mode too, and every rule change records who made it. A repo without the required ruleset (ADR 0017) stays in shadow mode.

**Kill switches.** A per-board Pause button. An instance-wide `ASHLOG_AUTO_MERGE=off` environment variable that beats every board setting. An automatic pause when a check on the default branch fails after an auto-merge, read the same way as CI reporting (ADR 0016). An automatic pause needs a person to resume.

## Consequences

- Each board gets an **auto-merge audit** view: every merge and shadow decision, with the rule, the conditions checked and their values, the commit, and any pause and who resumed it.
- Notification channels (ADR 0005) gain two events: **auto-merge paused**, on by default on each channel, and **auto-merged**, off by default.
- Ashlog's own repo does not use this. Its build tasks stay on GitHub Issues and the owner reviews every pull request (ADR 0013), except those on tickets the owner labels `auto-merge`, which a much simpler rule covers (ADR 0020). The feature is tested against a fixture repo.
- Who may turn auto-merge on, go live, edit rules, set the wait and resume a pause joins the RBAC wishlist (#27).
- Stretch goals within the feature: issues with several pull requests.
