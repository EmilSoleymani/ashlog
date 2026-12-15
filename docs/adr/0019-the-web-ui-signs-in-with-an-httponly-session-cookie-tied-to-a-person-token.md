# The web UI signs in with an HttpOnly session cookie tied to a person token

The API takes bearer tokens (ADR 0009), but a token kept in `localStorage` is readable by any script that runs on the page, so one XSS bug would leak a long-lived secret. The web UI instead signs in once and holds a **browser session**: an HttpOnly cookie that page script can never read. `POST /session` takes either the one-time setup code (a fresh install: it makes the first person token, named "Web sign-in", whose secret is never shown) or a person token, and sets the cookie. Agent tokens are refused (`person_only`): an agent has no browser and its calls must carry a run.

A browser session acts **through** the person token it was made from. Only a hash of the cookie's 256-bit secret is stored, in `browser_sessions` with the token's id, and every request re-checks the token: revoking it or letting it expire ends every session made from it on the next request, and a read-only token makes a read-only session. A session also ends on sign-out (`DELETE /session` deletes the row and clears the cookie) and after 30 days, whichever comes first. A request that fails with a dead cookie gets a 401 and a cookie-clearing `Set-Cookie`, and the UI goes back to sign-in, then returns to the page the person was on. We rejected putting the token itself in the cookie (signing out would have to revoke the token, and a stolen cookie would be a reusable API token), and sliding expiry (more writes per read for little gain on a single-person install).

Cross-site requests are refused twice over. The cookie is `SameSite=Strict`, and any write (every method but GET, HEAD and OPTIONS) made with the cookie must carry an `Origin` whose host is the host the request was sent to, or one listed in `ASHLOG_ALLOWED_ORIGINS`; a missing or foreign `Origin` answers `origin_not_allowed`. Sign-in itself refuses a foreign `Origin` too (login CSRF), but allows none, so scripts can still call it. Over TLS, directly or behind a trusted proxy (`X-Forwarded-Proto: https`), the cookie is `Secure` and named `__Host-ashlog_session`, which binds it to this host and path `/`; on plain-http loopback it is `ashlog_session` without `Secure`, because browsers would drop a `Secure` cookie there.

## Consequences

- `POST /session` joins `PUBLIC_ROUTES`. Bad codes and tokens there count toward the bad-token rate limit, like `POST /setup/token`.
- A bearer header wins over the cookie when both are sent, so API clients behave as before. `/mcp` takes bearer tokens only.
- `GET /session` tells the UI who it is signed in as; with a bearer token it answers 404.
- Sessions are not listed or revocable one by one in v1; revoking the token is the way to end them all. A sessions list in the token settings is a later idea.
