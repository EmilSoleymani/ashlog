import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "@ashlog/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpHelp, parseCommand, serveHelp } from "./commands.ts";
import { DEFAULT_URL } from "./mcp.ts";
import { DEFAULT_HOST, DEFAULT_PORT } from "./options.ts";

const CLI = fileURLToPath(new URL("./index.ts", import.meta.url));
const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

/** Every source file that runs in the `ashlog` process, without tests and the fake GitHub. */
function sources(): { path: string; text: string }[] {
  return ["cli", "core", "server"].flatMap((name) => {
    const root = join(PACKAGES, name, "src");
    return readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => !/\.test\.ts$|github-fake\.ts$|test-\w+\.ts$/.test(file))
      .map((file) => join(root, file))
      .map((path) => ({ path, text: readFileSync(path, "utf8") }));
  });
}

describe("--help", () => {
  it("lists every environment variable the process reads", () => {
    const names = new Set<string>();
    for (const { path, text } of sources()) {
      if (path.endsWith("commands.ts")) continue;
      for (const [, name] of text.matchAll(/\benv(?:\.|\[")([A-Z][A-Z0-9_]+)/g)) {
        names.add(name as string);
      }
    }
    // The scan itself works: it finds a variable of each command and one the core reads.
    expect([...names]).toEqual(
      expect.arrayContaining(["ASHLOG_PORT", "ASHLOG_TOKEN", "ASHLOG_SECRET_KEY"]),
    );
    const help = `${serveHelp()}\n${mcpHelp()}`;
    expect([...names].filter((name) => !new RegExp(`\\b${name}\\b`).test(help))).toEqual([]);
  });

  it("lists every flag the CLI reads", () => {
    const names = new Set<string>();
    for (const { path, text } of sources()) {
      if (!path.includes(join("cli", "src"))) continue;
      for (const [, name] of text.matchAll(/\bflags(?:\.|\[")([a-z][a-z-]*)/g)) {
        names.add(name as string);
      }
    }
    // `resolveDataLocation` in the core reads these two from the same flags.
    names.add("data").add("db");
    expect([...names]).toEqual(expect.arrayContaining(["port", "tls-cert", "token"]));
    const help = `${serveHelp()}\n${mcpHelp()}`;
    expect([...names].filter((name) => !new RegExp(`--${name}(?![\\w-])`).test(help))).toEqual([]);
  });

  it("lists each command and states the real defaults", () => {
    expect(serveHelp()).toMatch(/^ {2}ashlog {2,}\S/m);
    expect(serveHelp()).toMatch(/^ {2}ashlog mcp {2,}\S/m);
    expect(serveHelp()).toContain(`(default: ${DEFAULT_PORT})`);
    expect(serveHelp()).toContain(`(default: ${DEFAULT_HOST})`);
    expect(mcpHelp()).toContain(`(default: ${DEFAULT_URL})`);
  });
});

describe("parseCommand", () => {
  it("reads flags for each command", () => {
    expect(parseCommand([])).toEqual({ command: "serve", flags: {} });
    expect(parseCommand(["--data", "d", "-p", "4000", "--trust-proxy"])).toEqual({
      command: "serve",
      flags: { data: "d", port: "4000", "trust-proxy": true },
    });
    expect(parseCommand(["mcp", "--run", "7"])).toEqual({ command: "mcp", flags: { run: "7" } });
  });

  it.each([
    [["nope"], "Unknown command 'nope'", "ashlog --help"],
    [["--nope"], "'--nope'", "ashlog --help"],
    [["--port", "--db"], "'--port'", "ashlog --help"],
    [["--port", "4000", "mcp"], "'mcp'", "ashlog --help"],
    [["mcp", "--db", "x"], "'--db'", "ashlog mcp --help"],
  ])("explains %j in one line that points to --help", (args, reason, help) => {
    expect(() => parseCommand(args)).toThrow(reason);
    expect(() => parseCommand(args)).toThrow(`Run "${help}"`);
    expect(() => parseCommand(args)).not.toThrow("\n");
  });
});

describe("the ashlog command", () => {
  let root: string;
  let cwd: string;
  let env: Record<string, string | undefined>;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ashlog-cli-"));
    cwd = join(root, "cwd");
    mkdirSync(cwd);
    env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith("ASHLOG_")) delete env[name];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  /** Runs the CLI until it ends, or until it says it is running and is then stopped. */
  function run(args: string[]) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", CLI, ...args],
        { cwd, env },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d;
        if (stdout.includes("Ashlog is running at")) child.kill();
      });
      child.stderr.on("data", (d) => {
        stderr += d;
      });
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
  }

  it("prints the version its package has", async () => {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    expect(JSON.parse(manifest).version).toBe(VERSION);
    expect(await run(["--version"])).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });
  });

  it("prints help for each command and starts nothing", async () => {
    expect(await run(["--help"])).toEqual({ code: 0, stdout: `${serveHelp()}\n`, stderr: "" });
    expect(await run(["mcp", "--help"])).toEqual({ code: 0, stdout: `${mcpHelp()}\n`, stderr: "" });
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("exits 1 with one line for an unknown command or flag", async () => {
    for (const args of [["nope"], ["--nope"], ["mcp", "--nope"]]) {
      const { code, stdout, stderr } = await run(args);
      expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
      expect(stderr).toMatch(/^ashlog: .*--help.*\n$/);
    }
  });

  it("starts in the data folder, with the key file beside the database", async () => {
    const folder = join(root, "data");
    const { stdout } = await run(["--data", folder, "--port", "0"]);
    expect(stdout).toContain(`Data folder: ${folder}\n`);
    expect(readdirSync(folder)).toEqual(expect.arrayContaining(["ashlog.db", "ashlog.db.key"]));
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("starts on an exact file with --db and makes no data folder", async () => {
    const db = join(root, "exact.db");
    env.ASHLOG_DATA_DIR = join(root, "unused");
    const { stdout } = await run(["--db", db, "--port", "0"]);
    expect(stdout).toContain(`Database: ${db}\n`);
    expect(existsSync(db)).toBe(true);
    expect(existsSync(join(root, "unused"))).toBe(false);
  });
});
