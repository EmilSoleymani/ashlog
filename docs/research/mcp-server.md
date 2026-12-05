# MCP server for Ashlog: how to build and connect it (researched 2026-12-05)

## Answer

1. **SDK:** Use the official TypeScript SDK **v2**: `@modelcontextprotocol/server`, plus `@modelcontextprotocol/node` or `@modelcontextprotocol/express`/`hono`/`fastify`. v2 is the stable line and implements the **2026-07-28** spec, which is the latest revision. On npm, `@modelcontextprotocol/server` is at **2.4.0** (published 2026-10-23). The old `@modelcontextprotocol/sdk` 1.x package still gets releases (1.32.2), but it is the legacy line. [1][2]
2. **Transport:** Make **Streamable HTTP** the main transport and mount it at `/mcp` **in the same process** as the Ashlog HTTP API. Since 2026-07-28 the protocol is stateless: there are no sessions and no `initialize` handshake. This makes MCP one more stateless route. [4][5][6] Also offer a small **stdio** entry point (`ashlog mcp --url … --token …`) for desktop clients that only start local processes.
3. **Auth:** Use a **personal API token sent as `Authorization: Bearer`** for local and self-hosted setups. Claude Code, claude.ai custom connectors and the SDK's `requireBearerAuth` all support this. [7][8][9] Add the spec's OAuth 2.1 resource-server model (RFC 9728 metadata, audience-checked tokens) later, for multi-user hosted instances. The spec says authorization is optional. [10]
4. **Clients:**
   - **Claude Code:** `claude mcp add --transport http ashlog http://127.0.0.1:PORT/mcp --header "Authorization: Bearer $ASHLOG_TOKEN"`. Localhost works. [7]
   - **Claude Desktop:** stdio servers go in `claude_desktop_config.json` or a `.mcpb` Desktop Extension. [11][12]
   - **claude.ai** (and remote connectors in Desktop and mobile): Anthropic's cloud makes the connection, so the server needs a **public HTTPS URL on port 443**. A localhost-only instance cannot be reached. [8]
5. **Tools:** Write about **15–25 workflow-shaped, hand-written tools** with honest annotations, `outputSchema` plus `structuredContent`, cursor or limit pagination with small defaults, and actionable `isError` results. **Do not generate tools 1:1 from the OpenAPI file.** Share the Zod schemas between the OpenAPI spec and the tools instead. [13][14][15]

## Detail

### Spec and SDK status
- The **2026-07-28** revision is final, not a release candidate. The TypeScript, Python, Go and C# SDKs supported it on release day. [16] Its main changes [4]:
  - Removes protocol sessions and `Mcp-Session-Id`.
  - Removes the `initialize` handshake. Version and capabilities travel in each request's `_meta`.
  - Adds `server/discover`.
  - Replaces server-initiated requests with Multi Round-Trip Requests (`input_required`).
  - Adds `subscriptions/listen` for change notifications.
  - Requires `Mcp-Method`/`Mcp-Name` headers.
  - Adds cache hints (`ttlMs`, `cacheScope`).
  - Moves tasks out of the core into an extension.
  - Deprecates Roots, Sampling and Logging, the old HTTP+SSE transport, and Dynamic Client Registration (in favour of Client ID Metadata Documents).
- In SDK v2 you register tools with `McpServer.registerTool(name, {title, description, inputSchema, outputSchema, annotations}, handler)`, using Zod v4 schemas. Arguments are checked against the schema before the handler runs. [2][14] v1 users have a migration guide and a codemod. [2][17]

### Transports
- **stdio:** the client starts the server as a subprocess. Credentials come from the environment, not OAuth. [10][11]
- **Streamable HTTP:** one POST endpoint. Each request gets either a JSON reply or an SSE stream scoped to that request. Requirements [5]:
  - Servers **MUST validate `Origin`**, to prevent DNS rebinding.
  - When running locally they **SHOULD bind to 127.0.0.1**.
  - They **SHOULD authenticate** every connection.
- **Why HTTP for Ashlog:** Ashlog is already an HTTP server that runs all the time. Streamable HTTP serves Claude Code directly, serves claude.ai once the instance is public, and lets several agents share one instance. stdio is only a compatibility shim.

### Same process?
**Yes.** In SDK v2, `createMcpHandler(factory)` returns a web-standard `fetch` handler that keeps no state between requests. You wrap it with `toNodeHandler`, or use the Express, Hono or Fastify adapters, and mount it next to your other routes. [6] The handler checks **neither Host/Origin nor tokens**, so you must put middleware in front of it:
- `createMcpExpressApp`/`createMcpHonoApp`, or `localhostHostValidation()` and `localhostOriginValidation()`, plus your bearer check.
- Pass `authInfo` to the handler; tools read it as `ctx.http.authInfo`. [6][9]

Benefits of the same process: one auth system, one audit log, no extra service to run, and tools call Ashlog's **service layer directly**, not through HTTP. The design is stateless, so horizontal scaling is not a concern. [4][6] Stateful flows such as "draft a batch, then commit" should return explicit handles that the model passes back in later calls. [15]

### Auth
- **Spec model** (HTTP only, optional) [10]:
  - The MCP server is an OAuth 2.1 resource server.
  - It **MUST** publish RFC 9728 Protected Resource Metadata.
  - It **MUST** check that each token was issued for it (audience, RFC 8707).
  - It returns 401/403 with `WWW-Authenticate`.
  - Clients should register via CIMD; DCR is deprecated. [4]
- **SDK helpers:** `requireBearerAuth({verifier, requiredScopes, expectedResource})` and `mcpAuthMetadataRouter` (both v2). [9]
- **Recommendation:** v1 uses a `verifyAccessToken` that looks up Ashlog API tokens: hashed, scoped (`read`, `write`, `admin`), and revocable. Claude Code supports static headers with `${VAR}` expansion in `.mcp.json`. [7] claude.ai custom connectors accept a static key as a Bearer header; on Team and Enterprise plans every member shares that key. [8] That sharing is the reason to add OAuth when instances have more than one user.

### Connecting each client
- **Claude Code** [7]:
  - Scopes are local (`~/.claude.json`), project (`.mcp.json`, shareable) and user.
  - `claude mcp add-json` takes a full JSON config.
  - OAuth uses `/mcp` or `claude mcp login`.
  - SSE is deprecated. In `.mcp.json`, set `"type": "http"`: an entry with a `url` but no `type` is treated as stdio and skipped.
- **Claude Desktop:**
  - Local servers: stdio entries under `mcpServers` in `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows). [11]
  - Packaged servers: `.mcpb` Desktop Extensions (a `manifest.json`, built with `mcpb pack`), installed from Settings > Extensions. [12]
  - Remote servers use the same cloud custom connectors as claude.ai. [8]
- **claude.ai** [8]:
  - Add the server under Customize > Connectors > Add custom connector. Free plans get one.
  - Requests come from Anthropic's IP ranges, so the server must be reachable from the public internet over HTTPS on port 443. Private networks and VPNs need an IP allowlist.
  - Auth options: OAuth, a static key, or none.
  - For self-hosters, document a reverse proxy with TLS (or a tunnel) in front of `/mcp`.

### Tool design
- **Coarse or fine-grained:** Anthropic advises against wrapping every endpoint. Consolidate around workflows and namespace related tools, for example `ashlog_issue_*`. Return readable fields, not just UUIDs. Offer `response_format: concise|detailed`. [13] Suggested set:
  - `search_issues`
  - `get_issue` (with children, blockers and notes)
  - `create_issue`
  - `update_issue`
  - `move_issue` (column and position)
  - `set_parent`
  - `add_blocker`/`remove_blocker`
  - `add_epic_note`
  - `list_boards`/`get_board`
  - `delete_issue`

  This covers everything a person can do without one tool per REST route.
- **Annotations** are untrusted hints with pessimistic defaults: `readOnlyHint=false`, `destructiveHint=true`, `idempotentHint=false`, `openWorldHint=true`. Clients use them to decide when to ask for confirmation. [15][18] Set them on every tool:
  - Reads: `readOnlyHint: true`.
  - Create, update and move: `destructiveHint: false`.
  - `move_issue` and `set_parent`: also `idempotentHint: true`.
  - `delete_issue`: `destructiveHint: true`.
  - All tools: `openWorldHint: false`, since Ashlog is a closed domain.
- **Structured output:** declare `outputSchema` and return `structuredContent`. Also return a text block for older clients; the SDK adds one automatically if you leave it out. [14][15]
- **Pagination:** MCP's own cursor pagination covers only list methods such as `tools/list`. [19] For tool results, give tools `limit` (default about 25) and `cursor` arguments, and return `nextCursor` and `total` in the output. Claude Code limits tool responses to about 25k tokens by default. [13]
- **Errors** [15]:
  - Use JSON-RPC protocol errors only for unknown tools or malformed requests.
  - Report domain failures as `isError: true` results the model can fix. Example: `"Cannot move ASH-42 to Done: blocked by ASH-17 (open). Resolve or remove the blocker first."`
  - Include structured `{code, message, hint}` fields where useful.
  - Errors should name the fix and show valid input. [13]
- **Tool list:** keep the order deterministic, which helps prompt caching. [20] Validate inputs and rate-limit calls. [15]

### Generating tools from OpenAPI
**Not advisable as the main approach.** A 1:1 mapping from endpoints produces many low-level tools, which goes against Anthropic's evidence that fewer, consolidated, well-described tools perform better. [13] What is worth doing: define request and response Zod schemas once, then feed them to both the OpenAPI document and `registerTool`, so the API and the tools cannot drift apart. [14] (This is my own design inference, not stated in a source.)

## Sources
1. npm registry, `@modelcontextprotocol/server` and `@modelcontextprotocol/sdk` version and time metadata (queried 2026-12-05). https://www.npmjs.com/package/@modelcontextprotocol/server
2. MCP TypeScript SDK v2 docs. https://ts.sdk.modelcontextprotocol.io/v2/
3. (unused)
4. Spec 2026-07-28 changelog. https://modelcontextprotocol.io/specification/2026-07-28/changelog
5. Streamable HTTP transport. https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
6. SDK v2, Serving over HTTP. https://ts.sdk.modelcontextprotocol.io/v2/serving/http.md
7. Claude Code MCP docs. https://code.claude.com/docs/en/mcp
8. Custom connectors using remote MCP. https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
9. SDK v2, Authorization. https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization.md
10. Spec, Authorization. https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
11. Connect to local MCP servers. https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers
12. Local MCP servers on Claude Desktop (extensions). https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop
13. Anthropic, Writing effective tools for agents. https://anthropic.com/engineering/writing-tools-for-agents
14. SDK v2, Tools. https://ts.sdk.modelcontextprotocol.io/v2/servers/tools.md
15. Spec, Tools. https://modelcontextprotocol.io/specification/2026-07-28/server/tools
16. MCP blog, 2026-07-28 release. https://blog.modelcontextprotocol.io/posts/2026-07-28/
17. SDK v2 upgrade guide. https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2
18. MCP blog, Tool annotations. https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/
19. Spec, Pagination. https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination
20. Spec, Tools (deterministic ordering); see also [4]. https://modelcontextprotocol.io/specification/2026-07-28/server/tools
