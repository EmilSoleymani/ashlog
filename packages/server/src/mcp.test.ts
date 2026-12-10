import {
  agentProtocol,
  createBoard,
  createIssue,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  startRun,
} from "@ashlog/core";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";
import { type AnyTool, tokenKind, toolsFor, WORKFLOW_TOOLS } from "./mcp.ts";
import { testApp } from "./test-app.ts";

function setup() {
  const db = createTestDatabase();
  const app = createApp({ db, allowedOrigins: ["https://ashlog.example.com"] });
  createBoard(db, DEFAULT_PERSON, { key: "ASH", name: "Ashlog" });
  createIssue(db, DEFAULT_PERSON, "ASH", { type: "story", title: "Serve MCP" });
  const person = createToken(db, DEFAULT_PERSON, { kind: "person", name: "cc" }).secret;
  const readOnly = createToken(db, DEFAULT_PERSON, {
    kind: "person",
    name: "phone",
    readOnly: true,
  }).secret;
  const agent = createToken(db, DEFAULT_PERSON, {
    kind: "agent",
    name: "loop",
    agent: "night-loop",
  }).secret;
  /** An SDK client whose requests go straight into app.request(). */
  const connect = async (secret: string, headers: Record<string, string> = {}) => {
    const client = new Client({ name: "test", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${secret}`, ...headers } },
      fetch: async (input, init) => app.request(String(input), init),
    });
    await client.connect(transport);
    return client;
  };
  const post = (headers: Record<string, string>) =>
    app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  return { db, app, person, readOnly, agent, connect, post };
}

describe("/mcp", () => {
  it("lists the read tools and serves the agent protocol as instructions", async () => {
    const { person, connect } = setup();
    const client = await connect(person);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "list_boards",
      "get_board",
      "search_issues",
      "get_issue",
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(client.getInstructions()).toBe(agentProtocol());
  });

  it("returns the same data as the HTTP routes", async () => {
    const { person, connect, app } = setup();
    const client = await connect(person);
    const http = async (path: string) =>
      (await app.request(path, { headers: { authorization: `Bearer ${person}` } })).json();
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })).structuredContent;
    expect(await call("list_boards", {})).toEqual(await http("/boards"));
    expect(await call("get_board", { key: "ASH" })).toEqual(await http("/boards/ASH"));
    expect(await call("get_issue", { ref: "ASH-1" })).toEqual(await http("/issues/ASH-1"));
    expect(await call("search_issues", { q: "mcp", detail: "full" })).toEqual(
      await http("/search/issues?q=mcp&detail=full"),
    );
  });

  it("returns domain errors as tool results with code, message and hint", async () => {
    const { person, connect } = setup();
    const client = await connect(person);
    const res = await client.callTool({ name: "get_issue", arguments: { ref: "ASH-99" } });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toEqual({
      code: "not_found",
      message: expect.any(String),
      hint: expect.any(String),
    });
  });

  it("lets a read-only token read over MCP", async () => {
    const { readOnly, connect } = setup();
    const client = await connect(readOnly);
    const res = await client.callTool({ name: "list_boards", arguments: {} });
    expect(res.isError).toBeFalsy();
  });

  it("makes an agent carry a live run, as an argument or the Ashlog-Run header", async () => {
    const { db, agent, connect } = setup();
    const actor = { kind: "agent" as const, id: "night-loop" };
    const run = startRun(db, actor, {
      harness: "claude-code",
      host: "cloud",
      sessionLink: "https://x",
    });
    const client = await connect(agent);
    const without = await client.callTool({ name: "list_boards", arguments: {} });
    expect(without.structuredContent).toMatchObject({ code: "run_required" });
    const withArg = await client.callTool({ name: "list_boards", arguments: { run_id: run.id } });
    expect(withArg.isError).toBeFalsy();
    const byHeader = await connect(agent, { "ashlog-run": String(run.id) });
    expect((await byHeader.callTool({ name: "list_boards", arguments: {} })).isError).toBeFalsy();
  });

  it("refuses requests without a valid token", async () => {
    const { post } = setup();
    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: "Bearer nope" })).status).toBe(401);
  });

  it("refuses a browser Origin that is not loopback or allowed", async () => {
    const { person, post } = setup();
    const auth = { authorization: `Bearer ${person}` };
    const bad = await post({ ...auth, origin: "http://evil.example" });
    expect(bad.status).toBe(403);
    expect(await bad.json()).toMatchObject({ code: "origin_not_allowed" });
    expect((await post({ ...auth, origin: "http://localhost:5173" })).status).not.toBe(403);
    expect((await post({ ...auth, origin: "https://ashlog.example.com" })).status).not.toBe(403);
  });
});

describe("GET /agent-protocol", () => {
  it("serves the same text as the MCP instructions", async () => {
    const res = await testApp().request("/agent-protocol");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(await res.text()).toBe(agentProtocol());
  });
});

describe("tools per token", () => {
  it("shows each token kind only the tools that declare it", () => {
    const fake = (name: string, kinds: AnyTool["kinds"]): AnyTool => ({
      ...(WORKFLOW_TOOLS[0] as AnyTool),
      name,
      kinds,
    });
    const tools = [fake("read", ["person", "read_only", "agent"]), fake("claim_next", ["agent"])];
    expect(toolsFor("person", tools).map((t) => t.name)).toEqual(["read"]);
    expect(toolsFor("read_only", tools).map((t) => t.name)).toEqual(["read"]);
    expect(toolsFor("agent", tools).map((t) => t.name)).toEqual(["read", "claim_next"]);
  });

  it("tells token kinds apart", () => {
    expect(tokenKind({ actor: DEFAULT_PERSON, readOnly: false })).toBe("person");
    expect(tokenKind({ actor: DEFAULT_PERSON, readOnly: true })).toBe("read_only");
    expect(tokenKind({ actor: { kind: "agent", id: "a" }, readOnly: false })).toBe("agent");
  });

  it("every read tool is open to every kind and marked read-only", () => {
    for (const t of WORKFLOW_TOOLS) {
      expect(t.kinds.length, t.name).toBeGreaterThan(0);
      expect(t.annotations.readOnlyHint, t.name).toBe(true);
    }
  });
});
