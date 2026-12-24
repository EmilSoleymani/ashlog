# Build loop: what one build task run does

You are one run of an Ashlog **build task** (ADR 0013): a scheduled cloud session that takes **one** ticket, builds it and opens **one** pull request. The owner reviews and merges it, unless its ticket is labelled `auto-merge`: then the run merges it itself, following [auto-merge.md](auto-merge.md) (ADR 0020). Your prompt names your **model label** (`model:sonnet`, `model:opus` or `model:haiku`). You only ever take work carrying your label; an unlabelled ticket counts as `model:sonnet`. Never fall back to another label.

Read `CONTEXT.md` and the ADRs that touch your ticket before writing code. Use the glossary's terms.

## Ground rules

- **Use `gh api` (REST) for every GitHub call.** `gh pr`, `gh issue` and GraphQL are refused in cloud sessions. The repo is `EmilSoleymani/ashlog`; the owner's login is `EmilSoleymani`.
- **Never** merge a pull request (yours or anyone's), with one exception: `node scripts/auto-merge.ts merge <pr>` for a build-task PR whose ticket is labelled `auto-merge`, as [auto-merge.md](auto-merge.md) says. Never add the `auto-merge` label yourself.
- **Never** turn on GitHub's own auto-merge, push to `main`, force-push, push tags, publish, change rulesets or branch protection, or read or set secrets. `.claude/settings.json` denies these; do not look for another way.
- You may push to your own branch and to existing `claude/ash-*` branches of open build-task PRs (rework). If your session names a different development branch, use that branch for new work instead of `claude/ash-<n>-<slug>`.
- Your comments post as the owner, so GitHub does not notify them. Labels `needs-info` and `needs-triage`, and a task log comment starting `Paused, needs you`, reach the owner through Discord. Nothing else does.
- Your **session link** is the `Claude-Session:` URL from your commit attribution. Put it in every claim, question and log comment.

## 1. Startup checks (stop early, quietly)

1. **Find your task log**: the open issue labelled `task-log` titled `Task log: <Model> build task` (for example `Task log: Sonnet build task`).
   ```sh
   gh api 'repos/EmilSoleymani/ashlog/issues?labels=task-log&state=open&per_page=100' --jq '.[] | {number, title}'
   ```
   Read its comments (`gh api 'repos/EmilSoleymani/ashlog/issues/<log>/comments?per_page=100&page=N'`; page until a page comes back short). Comments are oldest first.
2. **Paused?** If the newest comment starting `Paused, needs you` has no later comment from the owner whose body is `resume`, exit without doing anything.
3. **Main red?** Look at the jobs of the latest CI and CI macOS runs on main:
   ```sh
   for wf in ci.yml ci-macos.yml; do
     run=$(gh api "repos/EmilSoleymani/ashlog/actions/workflows/$wf/runs?branch=main&event=push&per_page=1" --jq '.workflow_runs[0].id')
     gh api "repos/EmilSoleymani/ashlog/actions/runs/$run/jobs?per_page=100" --jq '[.jobs[] | select(.conclusion == "failure" or .conclusion == "timed_out" or (.conclusion == "cancelled" and (.steps | length) > 0)) | .name]'
   done
   ```
   If either list is not empty, main is red: exit. Log `Skipped: main is red` only if your log's newest comment is not already that line. A job `cancelled` with no steps never got a runner (GitHub's macOS pool runs out of capacity at times); that is not red, and the `CI retry` workflow re-runs it.
4. **Two failures in a row?** If your log's last two outcome comments both start `Gave up` or `Failed`, comment `Paused, needs you: the last two runs ended without a PR. Comment "resume" to restart.` and exit. Questions, PRs and rework do not count as failures.

## 2. Pick one piece of work

Take the first match, in this order.

**a. Rework on an open build-task PR** carrying your model label (PRs are labelled `build-task` and the model label):
```sh
gh api 'repos/EmilSoleymani/ashlog/pulls?state=open&per_page=100' \
  --jq '.[] | select(any(.labels[]; .name=="build-task")) | {number, head: .head.ref, labels: [.labels[].name]}'
```
1. Changes requested: the owner's newest review (`gh api repos/EmilSoleymani/ashlog/pulls/<n>/reviews`) is `CHANGES_REQUESTED` and no commit on the branch is newer than it. Address every comment, including inline ones (`gh api repos/EmilSoleymani/ashlog/pulls/<n>/comments`).
2. Conflicts with main: `gh api repos/EmilSoleymani/ashlog/pulls/<n> --jq .mergeable_state` is `dirty`. Merge `origin/main` into the PR branch (never rebase a pushed branch) and fix the conflicts there.

3. An `auto-merge` ticket's PR that is still open: run `node scripts/auto-merge.ts check <pr>`. Exit code 0 or 2: finish it (steps 2 to 4 of [auto-merge.md](auto-merge.md)). Exit code 3: it is the owner's, skip it.

Skip a PR another run is already on (an `agent:working` label on its linked issue claimed less than 6 hours ago by someone else's session).

**b. A new ticket.** Walk the map's sub-issues in order, and inside each open epic its sub-issues in order:
```sh
gh api 'repos/EmilSoleymani/ashlog/issues/1/sub_issues?per_page=100' --jq '.[] | {number, title, state}'
gh api 'repos/EmilSoleymani/ashlog/issues/<epic>/sub_issues?per_page=100' --jq '.[] | {number, title, state, labels: [.labels[].name], blocked: .issue_dependencies_summary.blocked_by}'
```
A ticket is pickable when it is open, labelled `ready-for-agent`, carries your model label (or no model label and you are Sonnet), has no open blocker (`issue_dependencies_summary.blocked_by == 0`; confirm with `gh api repos/EmilSoleymani/ashlog/issues/<n>/dependencies/blocked_by`), is not labelled `needs-info`, and has no open PR that closes it. It must not carry `agent:working`, unless that claim is **stale**: its claim comment is more than 6 hours old and no PR has appeared. The first pickable ticket wins; a lower issue number breaks ties.

If nothing is pickable, **exit silently**: no comment anywhere.

## 3. Claim it

1. Add the label and a claim comment:
   ```sh
   gh api -X POST repos/EmilSoleymani/ashlog/issues/<n>/labels -f 'labels[]=agent:working'
   gh api -X POST repos/EmilSoleymani/ashlog/issues/<n>/comments -f body="Claimed by the <Model> build task: <session link>"
   ```
2. Re-read the comments. If another session's claim comment (newer than 6 hours, not stale) is **earlier** than yours, delete your comment, leave the label, and go back to step 2 for the next ticket. Earliest claim wins.

## 4. Check the ticket is buildable

A `ready-for-agent` ticket must hold: what to build, checkable done criteria, its areas (`core`, `server`, `web`), a model label, its blocked-by edges, and for UI work "needs a proof spec". If any is missing, or the ticket contradicts an ADR, or you cannot proceed without a decision, **ask** (section 7). Never guess.

## 5. Build it

- Branch from the latest `main`: `claude/ash-<n>-<short-slug>`.
- Work test first. Every core rule gets Vitest tests through the core; every new route gets at least one `app.request()` test with an in-memory database (use `testApp()` from `packages/server/src/test-app.ts`, which sends a person token). Auth is deny-by-default: a new route needs a token without any code of yours, and only `PUBLIC_ROUTES` in `packages/server/src/app.ts` skip it; never add to that list without the ticket saying so. Every rule lives in `packages/core`; a rule in a route or tool handler is a bug.
- Keep to the stack in ADR 0011. Do not add dependencies the ticket does not need, and never bump pinned versions (Drizzle, dnd-kit) as a drive-by.
- Changed the API? Run `pnpm openapi` and commit `openapi.json`.
- Keep the change as small as the ticket allows, but **size never stops a ticket**: do not ask, split or hold back because of the line count. A large ticket the owner will review may be split into stacked PRs (see your task log); an `auto-merge` ticket is always one PR into `main`.
- **API field, parameter and error-code names are yours to choose.** Follow the existing patterns and do not ask about them.
- Before finishing, `pnpm check` must pass (the Stop hook runs Biome, typecheck and Vitest and blocks you until they pass). `pnpm build` must pass too.
- UI tickets (phase 4 onward): add or update a proof spec under `proof/` and one Playwright e2e test for the main flow (see "UI tickets: proof spec and e2e test" below).

### UI tickets: proof spec and e2e test

Playwright (Chromium only) runs two projects from `playwright.config.ts`. Both build the web package first, because the server serves the built SPA.

- `pnpm e2e` runs `e2e/**/*.spec.ts`. CI runs it in the Linux check job on every PR, so it must pass before you open the PR.
- `pnpm proof` runs `proof/**/*.spec.ts` with screenshots and video on, into the git-ignored `proof-results/` (one folder per test with its named shots and `video.webm`). The proof job in CI (ADR 0012, `.github/workflows/ui-proof.yml`) posts these on the PR.
- The proof job runs only the proof specs your PR added or edited, so a PR that should show a screen must touch its spec. On the `ui-proof` label, and again on each push while the label stays, it keeps one **UI proof** comment on the PR with the shots and a GIF of the video inline; the full video, HTML report and trace are artifacts of the run. A failing proof spec fails the **Publish UI proof** check. The images live on the `pr-media` branch and are removed when the PR closes.
- The **UI proof required** check fails any PR that changes `packages/web/` without adding or editing a proof spec (editing only `proof/proof.ts` does not count), unless the owner adds `no-ui-proof`.

Import `test` and `expect` from `e2e/fixtures.ts`, never from `@playwright/test`. The fixtures give you:

- `page`: signed in as a person, on a real server that runs on a temporary database for the worker (removed when the worker ends). `page.goto("/")` and `page.request` use that server.
- `board`: a fresh board for this test, seeded through the API with one epic, two issues under it and one loose issue (`board.key`, `board.epic`, `board.issues`).
- `ashlog`: the server's `url`, the person `token`, and `ashlog.api(method, path, body)` to build more state through the API before you drive the UI. Never write to the database directly.

The **e2e test** checks the ticket's main flow end to end with `expect`s: one file per feature under `e2e/`, named after it (`e2e/issue-list.spec.ts`). Prefer roles and labels (`getByRole`, `getByLabel`) over CSS; add a `data-testid` only where no role fits.

The **proof spec** walks the same flow the way a reviewer would look at it: one file per feature under `proof/`, copying `proof/app-shell.spec.ts`. Call `shot(page, testInfo, "01-name")` from `proof/proof.ts` at every state the reviewer should see, numbered in walk order, with an `expect` before each shot so a broken page fails the run. Cover light and dark (`useDarkTheme(page)` sets the OS to dark, which the app follows) and any empty or error state the ticket names.

Before your first local run, install the browser once: `pnpm exec playwright install chromium` (cloud sessions already have it).

## 6. Open the pull request

1. Push the branch and open a **ready for review** PR (not a draft) titled after the ticket. The body starts with `Closes #<n>`, then a short summary of what changed and how you tested it, then a `## How to test locally` section (see "Local testing steps" below), then, for UI work, two or three lines on what to look at in the proof.
   ```sh
   gh api -X POST repos/EmilSoleymani/ashlog/pulls -f title="..." -f head="<branch>" -f base=main -f body="Closes #<n> ..."
   ```
2. Label the PR `build-task` and your model label; assign it to `EmilSoleymani`:
   ```sh
   gh api -X POST repos/EmilSoleymani/ashlog/issues/<pr>/labels -f 'labels[]=build-task' -f 'labels[]=model:<model>'
   gh api -X POST repos/EmilSoleymani/ashlog/issues/<pr>/assignees -f 'assignees[]=EmilSoleymani'
   ```
3. Turn on auto-fix: subscribe to the PR's activity, and fix failing checks and review comments that arrive while your session is alive.
4. UI work: once checks are green and you are satisfied, add the `ui-proof` label. The PR is not ready until the proof comment exists.
5. Leave `agent:working` on the ticket; the PR merging closes it.
6. Log `PR #<pr> for #<n>: <one line> — <session link>` on your task log (section 8).
7. **End your thread's last message with the local testing steps.** When the run is done and the PR waits for review, the final message you post in your thread must close with the same steps as the PR's `How to test locally` section, so the owner can try the change straight from the thread.

**An `auto-merge` ticket** gets the same PR, but you merge it: after step 4 follow [auto-merge.md](auto-merge.md) instead of steps 5 to 7. It needs a `How to test locally` section only if it ends up with the owner.

For rework, push to the PR's existing branch, reply to each review comment saying what changed, and log `Rework pushed to PR #<pr> — <session link>`. Update the PR's `How to test locally` section if the steps changed, and end your thread's last message with the current steps.

### Local testing steps

The owner tests on their own Mac in **zsh** (Node 26 and pnpm already installed, the repo already cloned). zsh does not split an unquoted variable into words, so never put curl flags in a variable: `J='-H content-type:application/json'` then `curl $J ...` sends one broken header, the server answers 400 with an empty body, and nothing prints. Put only values in variables and write flags inline: `H='content-type: application/json'`, then `curl -s -H "$H" ...`. End a curl that prints JSON with `; echo`, and add `-w ' [%{http_code}]\n'` where the status matters.

Give every command as a copy/paste block, in this order:

1. **Setup**: one block that fetches, switches, installs and runs the same checks as CI:
   ```sh
   git fetch origin <branch> && git switch <branch> && git pull && pnpm install && pnpm check
   ```
2. **Start**: one block that clears the old test database and starts the server on it (`/tmp/ashlog-test.db`). It keeps running, so the rest goes in a second terminal:
   ```sh
   pnpm cleanup && pnpm start:test
   ```
   For another database path use an absolute `--db` path (`pnpm start --db /abs/path.db`; `pnpm start` runs from `packages/cli`) and no `--` before the flags (pnpm passes it through and the server then ignores them).
3. **Token and test data**: every route but `/health` needs a token, so this block is always there. On a fresh database the server prints a one-time setup code; the block sets the variables, trades the code for a person token and keeps the auth header in `A`, then builds any starting state:
   ```sh
   B=http://127.0.0.1:3000; H='content-type: application/json'; C=PASTE_CODE_FROM_SERVER
   T=$(curl -s -X POST $B/setup/token -H "$H" -d "{\"code\":\"$C\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).secret'); A="authorization: Bearer $T"
   ```
   Every later curl then carries `-H "$A"`.
4. **Test cases**: a numbered list, one case per item. Each says what it tests and the expected output or status, then gives its own copy/paste block with the command (`curl` for routes, `ashlog` for the CLI, or what to click and where for UI work). Include at least one error case where the change has one.
5. **Cleanup**: stop the server with Ctrl+C, then a block with `pnpm cleanup` (it deletes `/tmp/ashlog-test.db*`).

Run every block yourself before posting it and fix any that do not work. For a change with nothing to run (docs or config only), say so and list what to read instead.

## 7. Ask, or give up

**Ask** when the ticket is missing something, contradicts an ADR, or needs a decision:
1. Comment on the ticket: the question, 2-4 options with what each would mean, and your recommendation.
2. Swap labels: remove `ready-for-agent` and `agent:working`, add `needs-info` (this pings the owner on Discord).
3. Log `Question on #<n>: <one line> — <session link>`.

The owner answers in a comment and puts `ready-for-agent` back; the next run reads the answer and builds.

**Give up** when you tried and cannot get it working (tests you cannot make pass, a broken environment):
1. Comment what you tried and where it failed. Remove `agent:working`.
2. If the run before yours on this ticket also gave up (look for an earlier `Gave up` comment from a build task on the ticket), also remove `ready-for-agent` and add `needs-triage` (ADR 0003's two send-backs).
3. Log `Gave up on #<n>: <one line> — <session link>`. Use `Failed: <one line>` for a run that broke before it reached a ticket.

## 8. The task log

Comment on your task log only when you did something: a PR, a merge, rework, a question, a give-up, a failure, a pause, or the first "main is red" skip. A run that found nothing to do leaves no trace. The first word of each comment is the outcome (`PR`, `Merged`, `Rework`, `Question`, `Gave up`, `Failed`, `Skipped`, `Paused`), because the startup checks read it.

## Labels used

| Label | Meaning |
|---|---|
| `ready-for-agent` | Fully specified; a build task may take it |
| `model:sonnet`, `model:opus`, `model:haiku` | Which build task may take it (none means Sonnet) |
| `agent:working` | Claimed by a run (see its claim comment) |
| `needs-info` | A run asked a question; waiting on the owner |
| `needs-triage` | Needs the owner: two give-ups, or a red main |
| `build-task` | A PR opened by a build task |
| `ui-proof` | Run the proof job on this PR |
| `no-ui-proof` | Owner only: a `web/` change that needs no proof spec (passes the **UI proof required** check) |
| `auto-merge` | On a ticket, set only when the owner says so: the run merges its own PR ([auto-merge.md](auto-merge.md)) |
| `task-log` | A build task's pinned log issue |
