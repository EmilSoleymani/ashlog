import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "@ashlog/server";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkServer, DEFAULT_URL, resolveShimOptions } from "./mcp.ts";

const CLI = fileURLToPath(new URL("./index.ts", import.meta.url));
const NODE_ARGS = ["--disable-warning=ExperimentalWarning", CLI, "mcp"];

describe("resolveShimOptions", () => {
  it("takes the token from --token over ASHLOG_TOKEN and adds /mcp to the server URL", () => {
    const options = resolveShimOptions({ token: "flag" }, { ASHLOG_TOKEN: "env" });
    expect(options.token).toBe("flag");
    expect(options.endpoint.href).toBe(`${DEFAULT_URL}/mcp`);
    expect(resolveShimOptions({}, { ASHLOG_TOKEN: "env" }).token).toBe("env");
    const env = { ASHLOG_TOKEN: "t", ASHLOG_URL: "https://ash.example/base/" };
    expect(resolveShimOptions({}, env).endpoint.href).toBe("https://ash.example/base/mcp");
    expect(resolveShimOptions({ url: "http://127.0.0.1:4000" }, env).endpoint.href).toBe(
      "http://127.0.0.1:4000/mcp",
    );
  });

  it("carries a run from --run or ASHLOG_RUN", () => {
    expect(resolveShimOptions({ token: "t" }, {}).run).toBeUndefined();
    expect(resolveShimOptions({ token: "t", run: "7" }, {}).run).toBe("7");
    expect(resolveShimOptions({ token: "t" }, { ASHLOG_RUN: "8" }).run).toBe("8");
  });

  it("refuses a missing token and a URL that is not http(s)", () => {
    expect(() => resolveShimOptions({}, {})).toThrow("No API token");
    expect(() => resolveShimOptions({ token: " " }, {})).toThrow("No API token");
    expect(() => resolveShimOptions({ token: "t", url: "nope" }, {})).toThrow("Invalid server URL");
    expect(() => resolveShimOptions({ token: "t", url: "ftp://x" }, {})).toThrow("http://");
  });
});

describe("checkServer", () => {
  const options = resolveShimOptions({ token: "t" }, {});
  const answering = (status: number) => async () => new Response(null, { status });

  it("passes when the server answers the ping", async () => {
    await expect(checkServer(options, answering(200))).resolves.toBeUndefined();
  });

  it("explains a refused token, a missing endpoint and an unreachable server", async () => {
    await expect(checkServer(options, answering(401))).rejects.toThrow("refused the API token");
    await expect(checkServer(options, answering(404))).rejects.toThrow("No MCP endpoint");
    await expect(checkServer(options, answering(500))).rejects.toThrow("answered 500");
    const down = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(checkServer(options, down)).rejects.toThrow("Cannot reach the Ashlog server");
  });
});

/** Runs `ashlog mcp` with no client attached and collects what it printed. */
function runCli(args: string[], env: Record<string, string>, input = "") {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [...NODE_ARGS, ...args], {
      env: { ...process.env, ASHLOG_TOKEN: "", ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.stdin.end(input);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("ashlog mcp against a running server", () => {
  let dir: string;
  let server: Awaited<ReturnType<typeof startServer>>;
  let person: string;

  const post = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${server.url}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return (res.status === 204 ? {} : res.json()) as Promise<{ secret: string; id: string }>;
  };

  const connect = async (token: string) => {
    const client = new Client({ name: "shim-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [...NODE_ARGS, "--url", server.url],
        env: { ...process.env, ASHLOG_TOKEN: token } as Record<string, string>,
        stderr: "pipe",
      }),
    );
    return client;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ashlog-shim-"));
    server = await startServer({
      port: 0,
      hostname: "127.0.0.1",
      dbPath: join(dir, "test.db"),
      trustProxy: false,
      allowedOrigins: [],
    });
    person = (await post("/setup/token", { code: server.setupCode })).secret;
  });

  afterAll(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("proxies tool listing and tool calls", async () => {
    const client = await connect(person);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("create_board");
    expect(tools).toContain("list_boards");
    await client.callTool({ name: "create_board", arguments: { key: "ASH", name: "Ashlog" } });
    const listed = await client.callTool({ name: "list_boards", arguments: {} });
    expect(listed.structuredContent).toMatchObject({ boards: [{ key: "ASH" }] });
    await client.close();
  });

  it("answers with an error once the token is revoked mid-session", async () => {
    const extra = await post("/tokens", { kind: "person", name: "shim" }, person);
    const client = await connect(extra.secret);
    await post(`/tokens/${extra.id}/revoke`, {}, person);
    await expect(client.listTools()).rejects.toThrow("refused the API token");
    await client.close();
  });

  it("still answers requests piped in before stdin closes", async () => {
    const input = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`;
    const piped = await runCli(["--url", server.url], { ASHLOG_TOKEN: person }, input);
    expect(piped.code).toBe(0);
    const answer = JSON.parse(piped.stdout.trim());
    expect(answer.id).toBe(1);
    expect(answer.result.tools.length).toBeGreaterThan(0);
  });

  it("fails on stderr, never stdout, for a missing or bad token", async () => {
    const missing = await runCli(["--url", server.url], {});
    expect(missing).toMatchObject({ code: 1, stdout: "" });
    expect(missing.stderr).toContain("No API token");
    const bad = await runCli(["--url", server.url], { ASHLOG_TOKEN: "ash_not_a_token" });
    expect(bad).toMatchObject({ code: 1, stdout: "" });
    expect(bad.stderr).toContain("refused the API token");
  });
});
