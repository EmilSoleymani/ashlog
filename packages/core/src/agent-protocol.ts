import { ERROR_CODES, type ErrorCode } from "./errors.ts";

/** What each error code tells a caller. Typed against ERROR_CODES, so a new code must say. */
const MEANINGS: Record<ErrorCode, string> = {
  not_found: "No such board, issue, column, label, comment, note or token.",
  validation_failed: "The input does not match the schema; the message names the field.",
  conflict: "The thing changed since you read it (if_version); `current` holds it now.",
  board_key_invalid: "Board keys are 2-10 capitals and digits, starting with a capital.",
  board_key_taken: "Another board has this key.",
  board_key_immutable: "A board key never changes; rename the board instead.",
  column_category_required: "No column of the needed status category exists.",
  column_not_empty: "Move the column's issues out before removing it.",
  hierarchy_invalid: "Epic > story/task/bug > sub-issue is the only nesting allowed.",
  parent_cycle: "The issue would end up under itself.",
  link_invalid: "An issue cannot be blocked by its own ancestor or descendant.",
  link_cycle: "The issue would end up blocking itself.",
  label_name_taken: "The board already has a label with this name.",
  label_archived: "The label is archived.",
  label_other_board: "The label belongs to another board.",
  issue_closed: "The issue is Done or Canceled, so this cannot change.",
  issue_claimed: "Someone else holds the issue.",
  issue_not_claimed: "Nobody holds the issue.",
  comment_not_author: "Only the comment's author may edit it.",
  not_an_epic: "Epic notes live only on epics.",
  update_too_long: "An epic update is at most 250 words.",
  unauthorized: "Send a live API token as `Authorization: Bearer`.",
  token_read_only: "The token is read-only; use one that may write.",
  person_only: "Only a person token may do this.",
  last_person_token: "That is your last full-access person token; make another before revoking it.",
  agent_only: "Only an agent token may do this.",
  outside_held_issue:
    "An agent changes only its held issue, its own sub-issues under it, links involving it and its epic's notes; comment instead.",
  run_holds_claim: "Your run already holds an issue; hand it back before claiming another.",
  questions_open: "The issue has open questions, so its readiness stays Needs info.",
  question_closed: "The question was already answered or withdrawn.",
  run_required: "Carry a live run of your agent; call start_run for one.",
  destination_not_https: "Notification destinations must be https URLs.",
  destination_unresolvable: "The destination's host name does not resolve.",
  destination_private: "The destination is a private address; the board must allow those.",
  secret_env_invalid: "An env: secret must name an ASHLOG_SECRET_* variable.",
  secret_env_missing: "The env: secret's variable is not set on the server.",
  origin_not_allowed: "The request's Origin is not allowed.",
  rate_limited: "Too many bad tokens from this client; wait and retry.",
  github_read_only:
    "Ashlog only reads from GitHub, except what a connection's write-back toggles allow.",
  github_failed: "GitHub refused or failed a request; the message has its status.",
  github_token_refused:
    "A GitHub token was refused for a connection: not a personal access token, refused by GitHub, or a fine-grained token with write permissions or no expiry.",
  github_app_refused:
    "A GitHub App setup was refused: its setup link expired or was used, or GitHub refused the code.",
  webhook_refused:
    "A GitHub webhook delivery without a valid signature was dropped; only GitHub calls that route.",
  payload_too_large: "The request body is larger than the route takes.",
  repo_not_reachable: "No GitHub connection reaches that repo, so a board cannot watch it.",
  ci_reporting_taken:
    "Another board already reports CI failures for that repo; only one board may per repo.",
  repo_not_watched:
    "The issue's board does not watch that repo, so neither it nor its pull requests can go on the issue.",
  internal: "A server fault; retrying may help.",
};

const SECTIONS = `# Ashlog agent protocol

Ashlog is an issue tracker that people and agents share. The server enforces every rule below whatever a harness reads; this text explains them.

## Tokens
A person token acts as its person; it may be read-only, which only reads. An agent token belongs to one agent and every call it makes must carry a live run. Each caller is shown only the tools its token may use.

## Runs
Start each execution with \`start_run\` (harness, host, session link, model); it returns a \`run_id\`. Send that \`run_id\` as an argument on every later call, or as the \`Ashlog-Run\` header. Any call counts as a heartbeat; \`heartbeat\` exists for long silent steps. Call \`end_run\` when done. A run with no call for 1 hour is stale and after 12 hours dead (per-board settings); a dead run loses its claim.

## Claiming
An agent gets work only through \`claim_next\` with the boards it works on: the server claims the highest-ranked pickable issue in one step. Pickable means Ready for agent, not blocked by an open issue and not held. Issues that need rework (changes were requested on an open pull request since the last done hand-back) come before fresh ones, with the \`reviews\` to address: push to the existing pull requests, then hand back done again. One claim per run. The claimed issue carries its \`repos\`: the repos its work happens in (its own list, else its parent's, else the board's default repo); decide which of them need changes. People may claim, take over or release any issue; their claims never expire.

## What an agent may change
Only the issue its run holds, sub-issues it creates under it, blocked-by links that involve it, its linked pull requests, and epic notes on its epic. It may comment on any issue. Create a sub-issue by sending \`parent\` with your held issue's key; you may mark your own sub-issues Ready for agent and set their tier, but not your held issue's. To split work, \`create_issues\` creates 1 to 50 issues in one all-or-nothing call: give items a temporary \`ref\` and name it in other items' \`parent\` or \`blockedBy\`; the error names the item that failed. Anything else fails with \`outside_held_issue\`: leave a comment instead.

## Pull requests
Put the issue key (such as ASH-42) in the branch name and the title of every pull request, and the line \`Ashlog-Run: <run_id>\` on its own in the body: Ashlog links them by these. Keep the claim until every pull request for the issue is open, then hand back done with all of them: done means every pull request for this issue is open. \`link_pull_request\` and \`unlink_pull_request\` fix a link by hand on your held issue; a link someone removed is never made again automatically.

## Hand back
End every claim with \`hand_back\`: **done** (with every pull request for the issue, all of them open), **needs a person** (with questions), or **gave up** (with what you tried). Done is refused without a pull request or with one on a repo the board does not watch; an issue repo that got none is named in the response and your summary comment. Gave up, expiry and a run ending while holding a claim are send-backs: the issue returns to Todo, and after two in a row it drops to Needs triage.

## Questions
Ask as part of a needs-a-person hand-back: two to four options, a recommended one with a reason, and Markdown context. Your claim ends and the issue becomes Needs info; go straight on to \`claim_next\`. Once every question is answered the issue is Ready for agent again, and claim next returns the answers with it.

## Model tiers
Every issue has a tier: frontier, standard or light, set on it, inherited from its parent or the board's default. It is a recommendation, never checked. \`claim_next\` takes optional tiers; with them only those tiers are considered, never others. Agents set tiers only on sub-issues they create under the issue they hold.

## Errors
Domain errors come back as tool results (HTTP: the status below) with \`code\`, \`message\` and \`hint\`. Follow the hint.
`;

/** The agent protocol in Markdown: MCP server instructions and GET /agent-protocol. */
export function agentProtocol(): string {
  const codes = (Object.keys(ERROR_CODES) as ErrorCode[]).map(
    (code) => `- \`${code}\` (${ERROR_CODES[code].status}): ${MEANINGS[code]}`,
  );
  return `${SECTIONS}\n${codes.join("\n")}\n`;
}
