import {
  agentProtocol,
  claimNext,
  createBoard,
  createIssue,
  createLabel,
  createTestDatabase,
  createToken,
  DEFAULT_PERSON,
  startRun,
  updateIssue,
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
  it("lists the tools each token may use and serves the agent protocol", async () => {
    const { person, readOnly, agent, connect } = setup();
    const names = async (secret: string) =>
      (await (await connect(secret)).listTools()).tools.map((t) => t.name);
    const reads = ["list_boards", "get_board", "search_issues", "get_issue"];
    const writes = [
      "update_issue",
      "add_blocker",
      "remove_blocker",
      "comment",
      "add_epic_note",
      "archive_issue",
      "restore_issue",
    ];
    expect(await names(person)).toEqual([...reads, "create_issues", ...writes, "create_board"]);
    expect(await names(agent)).toEqual([...reads, "create_issues", ...writes]);
    expect(await names(readOnly)).toEqual(reads);
    const client = await connect(person);
    expect(client.getInstructions()).toBe(agentProtocol());
    const { tools } = await client.listTools();
    const destructive = tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name);
    expect(destructive).toEqual(["remove_blocker", "archive_issue"]);
  });

  it("edits through the write tools, the same as the HTTP routes", async () => {
    const { db, person, connect, app } = setup();
    createIssue(db, DEFAULT_PERSON, "ASH", { type: "epic", title: "Epic" });
    createLabel(db, DEFAULT_PERSON, "ASH", { name: "ui" });
    const client = await connect(person);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, `${name}: ${JSON.stringify(res.content)}`).toBeFalsy();
      return res.structuredContent as Record<string, unknown>;
    };
    const http = async (path: string) =>
      (await (
        await app.request(path, { headers: { authorization: `Bearer ${person}` } })
      ).json()) as Record<string, unknown>;

    const edited = await call("update_issue", {
      ref: "ASH-1",
      title: "Serve MCP well",
      parent: "ASH-2",
      addLabels: ["ui"],
      if_version: 1,
    });
    expect(edited).toMatchObject({ title: "Serve MCP well", parentKey: "ASH-2", labels: ["ui"] });
    expect(await http("/issues/ASH-1")).toMatchObject(edited);
    const stale = await client.callTool({
      name: "update_issue",
      arguments: { ref: "ASH-1", title: "x", if_version: 1 },
    });
    expect(stale.structuredContent).toMatchObject({ code: "conflict", current: { key: "ASH-1" } });

    createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Blocker" });
    expect(await call("add_blocker", { ref: "ASH-1", blocker: "ASH-3" })).toMatchObject({
      blocked: true,
    });
    expect(await call("remove_blocker", { ref: "ASH-1", blocker: "ASH-3" })).toMatchObject({
      blocked: false,
    });
    const comment = await call("comment", { ref: "ASH-3", body: "Looks off." });
    expect((await http("/issues/ASH-3/comments")).comments).toEqual([comment]);
    const note = await call("add_epic_note", {
      epic: "ASH-2",
      note: { kind: "learning", title: "Tool lists", body: "MCP clients cache tool lists." },
    });
    expect((await http("/issues/ASH-2/notes")).notes).toEqual([note]);
    expect((await call("archive_issue", { ref: "ASH-3" })).archivedAt).not.toBeNull();
    expect((await call("restore_issue", { ref: "ASH-3" })).archivedAt).toBeNull();
    const board = await call("create_board", { key: "GAME", name: "Game" });
    expect(board).toEqual(await http("/boards/GAME"));
  });

  it("holds an agent's write tools to its held issue", async () => {
    const { db, agent, connect } = setup();
    createIssue(db, DEFAULT_PERSON, "ASH", { type: "task", title: "Held" });
    updateIssue(db, DEFAULT_PERSON, "ASH-2", { readiness: "ready_for_agent" });
    const actor = { kind: "agent" as const, id: "night-loop" };
    const run = startRun(db, actor, { harness: "cc", host: "cloud", sessionLink: "https://x" });
    claimNext(db, { ...actor, runId: run.id }, { boards: ["ASH"] });
    const client = await connect(agent, { "ashlog-run": String(run.id) });
    const held = await client.callTool({
      name: "update_issue",
      arguments: { ref: "ASH-2", title: "Held, renamed" },
    });
    expect(held.structuredContent).toMatchObject({ title: "Held, renamed" });
    const other = await client.callTool({
      name: "update_issue",
      arguments: { ref: "ASH-1", title: "Not mine" },
    });
    expect(other.structuredContent).toMatchObject({ code: "outside_held_issue" });
    const comment = await client.callTool({
      name: "comment",
      arguments: { ref: "ASH-1", body: "Found a problem here." },
    });
    expect(comment.structuredContent).toMatchObject({ actor: { kind: "agent", runId: run.id } });
    await expect(
      client.callTool({ name: "create_board", arguments: { key: "X1", name: "x" } }),
    ).rejects.toThrow(/create_board not found/);
  });

  it("creates issues with create_issues, the same as the HTTP route", async () => {
    const { person, connect, app } = setup();
    const client = await connect(person);
    const items = [
      { type: "task", title: "API", ref: "api", blockedBy: ["ASH-1"] },
      { type: "task", title: "UI", blockedBy: ["api"] },
    ];
    const res = await client.callTool({
      name: "create_issues",
      arguments: { board: "ASH", issues: items },
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({
      created: [
        { ref: "api", key: "ASH-2" },
        { ref: null, key: "ASH-3" },
      ],
    });
    const http = await app.request("/boards/ASH/issues/bulk", {
      method: "POST",
      headers: { authorization: `Bearer ${person}`, "content-type": "application/json" },
      body: JSON.stringify({ issues: items }),
    });
    expect(await http.json()).toEqual({
      created: [
        { ref: "api", key: "ASH-4" },
        { ref: null, key: "ASH-5" },
      ],
    });
    const bad = await client.callTool({
      name: "create_issues",
      arguments: { board: "ASH", issues: [{ type: "task", title: "X", parent: "ASH-99" }] },
    });
    expect(bad.structuredContent).toMatchObject({ code: "not_found" });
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

  it("only read-only tools are shown to read-only tokens", () => {
    for (const t of WORKFLOW_TOOLS) {
      expect(t.kinds.length, t.name).toBeGreaterThan(0);
      expect(t.kinds.includes("read_only"), t.name).toBe(t.annotations.readOnlyHint === true);
    }
  });
});
