# Per-board notification channels, with secrets encrypted outside the database's reach

The build plan ruled notifications out of v1. The owner narrowed that: a question is only useful if a person sees it soon, so v1 sends **notifications for three events only**: new questions, run stale and run dead. Each board has any number of **notification channels** (generic webhook, Discord webhook or Telegram bot chat), and each channel picks any of the three events, so stale and dead warnings can go to a muted channel while questions go to a loud one. Channels are per board rather than per install because different boards (the game, Ashlog itself) want different destinations. Stale and dead messages go to the channels of the board whose issue the run holds; a run holding nothing is idle and sends nothing.

Per-board channels put secrets (webhook URLs, bot tokens) in the database, so they are encrypted with AES-256-GCM using a key that is never stored in it: `ASHLOG_SECRET_KEY` if set, otherwise a key file generated on first start in the data folder. The server decrypts a secret only to send; the UI and API show it masked and only allow replacing it. A secret may instead be `env:NAME`, resolved per channel, where NAME must start with `ASHLOG_SECRET_` so a channel can never be pointed at another secret on the host. The owner asked for security best practice even where it costs more build time.

## Consequences

- Backup docs must say to back up the key file with the database; without it, channel secrets must be re-entered.
- Generic webhook payloads carry an HMAC-SHA256 signature header (per-channel signing secret) so receivers can verify the sender.
- Outgoing requests are https-only and refuse private, loopback and link-local addresses (checked after DNS resolution) unless a board setting allows them, for a receiver on a home network.
- One message per event (one per hand-back for questions), retried 3 times with backoff and logged; a failed send never blocks the hand-back or the expiry.
- Only people configure channels, in board settings or the HTTP API; MCP does not expose them. Each channel has a "Send test message" action, and saving an `env:` reference to a missing variable fails.
- Who may configure channels joins the admin permissions (RBAC) wishlist. A "recovered" message for stale runs is a stretch goal.
