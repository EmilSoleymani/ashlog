# Agents claim work through runs, with one atomic claim-next and heartbeat expiry

An agent is a stable name (`night-loop-2`, its harness, its host) and each execution is a **run**. Claims belong to the run, so the card can say who holds an issue, on which system and since when, and a dead run can lose its claim without touching the agent. The only way an agent gets work in v1 is **claim next**: the server picks the highest-ranked pickable issue from the boards the run names and claims it in one SQLite transaction. We rejected "list, then claim a chosen issue" for agents until it can be shown race-free under many parallel loops; it stays a later idea on the map.

The MCP spec (2026-07-28) has no sessions, and a cloud loop cannot keep a background timer, so a run identifies itself with a `run_id` argument on every call (a header is also accepted) and any such call counts as a heartbeat. Expiry is deliberately long: a run is stale after 1 hour and dead after 12 hours, both per-board settings, because one agent step can take a long time and a wrongly expired claim lets two loops build the same thing.

## Consequences

- One claim per run; people may hold many claims, theirs never expire, and they can take over or release an agent's claim at any time (role-based limits on this are a stretch goal).
- A claim that ends without the work done (gave up, expired, released by a person, or the run ended holding it) is a **send-back**: the issue returns to Todo, and after two in a row its readiness drops to Needs triage so one bad ticket cannot keep killing runs.
- Agents may only mark Ready for agent on sub-issues they create under the issue they hold, so a swarm cannot feed itself. A planner agent allowed to do more is a later idea.
- The same rules are served as MCP server instructions and at `GET /agent-protocol`, and are enforced by the server whatever a harness reads. The HTTP API and a small `ashlog` CLI give the same calls to harnesses without MCP; Claude Code is the first documented and tested harness.
