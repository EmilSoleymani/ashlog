# Build task runs merge the pull requests of tickets the owner labels auto-merge

Build tasks sat idle for most of a day while three pull requests waited for the owner (ADR 0013). Many tickets need nothing from them: the ticket settles what to build and tests can prove it. So the owner may label such a ticket `auto-merge`, and the run that builds it merges its own pull request. Everything else still waits for the owner. This is about Ashlog's own repo only; the product's auto-merge (ADR 0017, 0018) is a separate, later feature.

**The owner decides per ticket, up front.** The label goes on the ticket, on the owner's word. UI and wording choices, auth, tokens, secrets, CI, build rules, dependencies, and migrations that drop or move data stay with the owner. Size does not matter, and neither do API names left open: the owner is happy for runs to choose those.

**A script merges, not a merge call.** `scripts/auto-merge.ts` checks the label, the changed files against the ticket's areas, every CI check including the Windows and macOS matrix, an independent review of the exact commit, and that `main` is green and contained in the branch. Only then does it merge, pinned to the commit it checked. `.claude/settings.json` still denies direct merge calls, and the script refuses pull requests that change the script or the settings.

We rejected GitHub's own auto-merge, which waits only for the required checks and knows nothing of the ticket, and a workflow that merges with `GITHUB_TOKEN`, because its pushes to `main` do not start the main CI run. The owner chose to go live without a trial period.

## Consequences

- Runs act as the owner on GitHub, so nothing there can prove who set the label or who wrote the review comment. The rules keep an honest agent in bounds; they do not stop a hostile one.
- A pull request that fails a check only the owner can settle falls back to normal review.
- Merges go one at a time, each after a full CI run on `main`, and stop while `main` is red.
- The soft limit of about 400 changed lines in ADR 0013 no longer stops a ticket.
- The owner takes a pull request back by removing the label from its ticket.
