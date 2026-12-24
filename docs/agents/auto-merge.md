# Auto-merge: tickets whose pull request the run merges itself

A ticket labelled `auto-merge` is built like any other, but the build task run merges the pull request instead of leaving it for the owner (ADR 0020). The label goes on the **ticket**, and only on the owner's word: a run or a grooming session may suggest it, never decide it. The owner takes a pull request back at any time by removing the label from its ticket.

## Which tickets qualify

Suggest the label when a ticket is groomed and all of these hold:

- Automated tests can prove every acceptance criterion.
- It leaves no UI or user-facing wording open. A UI change qualifies only when the ticket already says exactly what appears, such as one more option in an existing list.
- It stays away from auth, tokens, secrets, public routes, CI, dependencies and the build rules.
- Any migration only adds tables, columns or indexes. Dropping, rebuilding or moving data is the owner's.
- Its `## Areas` section names every package it will touch. The merge script holds the pull request to it.

Two things never count against a ticket: its size, and API field, parameter or error-code names left open.

## What the run does

1. **Open the pull request** as build-loop.md section 6 says, steps 1 to 4: one pull request into `main` that closes exactly this ticket. For a `packages/web/` change, wait for the UI proof.
2. **Get an independent review.** Start one fresh subagent. Give it the ticket number, the pull request number and this section, and none of your own reasoning. It reads the ticket, the ADRs the ticket names and the whole diff, and reports:
   - an acceptance criterion that is not met, or that no test would catch breaking
   - a bug, or a rule that lives outside `packages/core`
   - anything the ticket did not ask for
   - anything the owner should decide, or that touches what the list above keeps with them

   Post its result as a comment on the pull request. The first line is exactly one of these, with the full head commit sha:
   ```
   Auto-merge review: pass at <sha>
   Auto-merge review: findings at <sha>
   ```
   Fix findings and review again; every push needs a new review. If a finding is the owner's to decide, stop and hand over (below).
3. **Run the full matrix on the branch**, because pull requests only run Linux:
   ```sh
   gh api -X POST repos/EmilSoleymani/ashlog/actions/workflows/ci.yml/dispatches -f ref=<branch>
   gh api -X POST repos/EmilSoleymani/ashlog/actions/workflows/ci-macos.yml/dispatches -f ref=<branch>
   ```
4. **Merge** with the script, never with a merge call of your own:
   ```sh
   node scripts/auto-merge.ts merge <pr>
   ```
   - Exit code 0: merged. Log `Merged PR #<pr> for #<n>: <one line> — <session link>` on your task log and say so in your thread's last message.
   - Exit code 2: not yet. It prints what is missing. Fix what is yours (merge `main` in when the branch is behind, then repeat steps 2 and 3), or wait for checks: end your turn and come back with a reminder about 15 minutes later. After four tries, stop and log `PR #<pr> for #<n>: waiting to auto-merge, <reason>`; a later run finishes it.
   - Exit code 3: hand it over.

**Hand over** when the script exits 3, the review finds something only the owner can decide, or you had to go beyond the ticket. Add the `How to test locally` section, comment on the pull request why it needs the owner, and finish as build-loop.md section 6 says for any other ticket. Never change the ticket, its labels or the script to get a pull request through.

## What the script checks

`scripts/auto-merge.ts` reads everything from GitHub at the moment it merges, and pins the merge to the commit it checked.

- **The owner's (exit 3):** no `auto-merge` label on the one ticket it closes, a ticket waiting on an answer, files outside the ticket's areas, or changes to the things listed under "Which tickets qualify".
- **Not yet (exit 2):** a check that is missing, running or red (the pull request run and all six matrix jobs), no passing review for the head commit, changes requested, conflicts, a branch behind `main`, or `main`'s newest `ci.yml` run not green. macOS on `main` (`ci-macos.yml`) is not looked at: the branch contains `main` and needs its own macOS jobs green.

Because `main` must be green and the branch up to date, pull requests merge one at a time, and a red `main` stops them all.
