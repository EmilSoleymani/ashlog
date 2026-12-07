# Ashlog itself merges agent pull requests, through a separate merger App, after approving them

Owners asked for an experimental, per-board way to let agent work merge without a person's review when the owner's rules are met (#31). This is a **stretch goal after v1**, off the v1 map. It is decided now so nothing in v1 closes it off.

**Ashlog merges, not the agent.** We rejected having Ashlog only tell the agent "allowed" and letting it merge with its own GitHub access. Ashlog could not enforce anything: an agent that ignored the answer would merge anyway, and every agent would need merge rights. Instead Ashlog checks the rules at the moment it merges and calls GitHub's merge endpoint pinned to the head commit it checked, so GitHub refuses the merge if anything was pushed since. The owner asked for security best practice even where it costs more build time.

**Where the write rights live.** This is the one exception to read-only connections (ADR 0006), and each install chooses how to make it:

- **Merger App** (recommended): a second private GitHub App per connection, made with the same manifest flow, asking only for Contents and Pull requests write. It is installed only on the repos picked for auto-merge. The read-only App stays read-only, so a leaked read key can merge nothing. The merger App's private key is a channel-style secret (ADR 0005), and only the merge code path can load it.
- **Write on the existing App**: the connection's App asks for the same two write permissions. It works, but the connection shows a red "not recommended" banner for as long as auto-merge is on, as classic tokens do.

Token connections can never auto-merge. A write token reaches every repo it covers, and Ashlog cannot hold it to merging only.

**Approve, then merge, and never bypass.** Agents usually open pull requests under the owner's GitHub account (ADR 0007), so the agent could merge them itself. Before merging, Ashlog submits an approving review as the App and then merges. A repo can go live for the **default branch** only if Ashlog sees an active ruleset on it that requires a pull request with at least one approval plus required status checks. It reads this through the branch rules endpoint, which needs only read access. With that ruleset, an agent acting as the owner cannot approve its own pull request, so Ashlog's approval is the only way agent work reaches the default branch without a person. Without it, the repo stays in shadow mode (ADR 0018). Ashlog is never a ruleset bypass actor.

**Target branches.** Each board has a list of allowed target branches as globs, `*` by default. Globs match the way GitHub rulesets name branches, and a bad regex can hang the server. Stacked pull requests are welcome. The ruleset check applies to the default branch and to any other branch that has a ruleset. Merging into an unprotected base gives an agent nothing it could not do by pushing there, so those need only the fixed checks (ADR 0018).

**Merge method.** A per-board setting, squash by default, and it must be one the repo allows. The commit message keeps the `Ashlog-Run` trailer and adds `Auto-merged-by: Ashlog (rule "<name>")`.

## Consequences

- Done on merge (ADR 0007) moves the issue to Done as usual. Activity shows "Merged by Ashlog, rule <name>, commit <sha>", and the card shows an **auto-merged** badge.
- The agent protocol tells agents never to merge and to hand back done as usual. The `hand_back` response says whether the pull request is eligible ("waiting 15 min under rule X") or lists why not. `claim_next` doesn't change.
- Adding the merger App, or write permissions on the existing App, makes GitHub ask the installer to approve them. Removing auto-merge from a connection drops the key, and the docs say how to uninstall the App.
- Who may set up merge rights on a connection joins the RBAC wishlist (#27).
