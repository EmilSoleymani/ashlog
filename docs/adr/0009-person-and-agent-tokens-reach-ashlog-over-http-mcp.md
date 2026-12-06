# Person and agent tokens, and one HTTP MCP endpoint that cloud loops can reach

The build plan had one API token for everything. That cannot tell you apart from a loop, and one leak would let anyone act as you. So Ashlog has named **API tokens** of two kinds. A **person token** acts as the person who made it: activity shows "Emil via Claude Code". It may be read-only, which suits a phone or a dashboard. An **agent token** belongs to exactly one agent (`night-loop-2`), so it can only speak as that agent, and every call it makes must carry a run. A run starts with `start_run`, which takes the harness, host, session link and model and returns a server-made `run_id`. It ends with `end_run`. A run that never ends goes stale and then dead as in ADR 0003. We rejected letting the harness make up its own run id, because ids could collide, and one agent token shared by all loops, because one stolen token could then pose as any of them. Per-agent tokens limited to chosen actions stay a stretch goal.

Tokens are made only in the UI or the HTTP API, never through MCP. Each is shown once and then stored hashed, with its name, kind, last use and a revoke button. Expiry is required: 90 days by default and at most 1 year. "Never" is allowed, but the token then shows a red warning like classic GitHub tokens (ADR 0006). Requests with bad tokens are rate-limited. The owner asked for security best practice even where it costs more build time.

MCP is served as Streamable HTTP at `/mcp` in the Ashlog server (see the MCP research). Scheduled cloud loops run on Anthropic's machines and cannot reach `localhost`, so the docs explain how to expose Ashlog through Cloudflare Tunnel or Tailscale Funnel. Ashlog listens on loopback by default. It refuses to listen on any other address unless it has TLS or is told it sits behind a trusted proxy. It always requires a token and checks `Origin`. A small `ashlog mcp` command gives the same tools over stdio for clients that only start local processes, such as Claude Desktop.

## Consequences

- An agent token's call without a valid run fails with an error that says to call `start_run`. A person token needs no run, and its claims never expire.
- The token list in the UI shows each token's kind, agent, expiry and last use, and warns 7 days before expiry like GitHub connections.
- The docs give a "connect your harness" page with the `claude mcp add` command, a `.mcp.json` example with `${ASHLOG_TOKEN}`, the tunnel setup for cloud loops and the stdio shim.
- Who may create and revoke tokens joins the RBAC wishlist (#27).
