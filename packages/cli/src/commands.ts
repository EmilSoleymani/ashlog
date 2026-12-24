import { parseArgs } from "node:util";

// The one list of what the `ashlog` command takes: the parser and --help both
// read it, so a flag cannot work without being documented.

interface Flag {
  type: "string" | "boolean";
  short?: string;
  /** The value's name in --help, for a string flag. */
  value?: string;
  /** The environment variable that sets the same thing; the flag wins. */
  env?: string;
  help: string;
}

const HELP = { type: "boolean", short: "h", help: "Show this help" } as const satisfies Flag;

const SERVE_FLAGS = {
  data: {
    type: "string",
    value: "folder",
    env: "ASHLOG_DATA_DIR",
    help: "Folder that holds the database, its key file and backups (default: see below)",
  },
  db: {
    type: "string",
    value: "file",
    env: "ASHLOG_DB",
    help: "Exact database file to use instead of a data folder",
  },
  port: {
    type: "string",
    short: "p",
    value: "number",
    env: "ASHLOG_PORT",
    help: "Port to listen on (default: 3000)",
  },
  host: {
    type: "string",
    value: "address",
    env: "ASHLOG_HOST",
    help: "Address to listen on (default: 127.0.0.1); others need TLS or --trust-proxy",
  },
  "tls-cert": {
    type: "string",
    value: "file",
    env: "ASHLOG_TLS_CERT",
    help: "TLS certificate (PEM) to serve HTTPS with; needs --tls-key",
  },
  "tls-key": {
    type: "string",
    value: "file",
    env: "ASHLOG_TLS_KEY",
    help: "TLS private key (PEM); needs --tls-cert",
  },
  "trust-proxy": {
    type: "boolean",
    env: "ASHLOG_TRUST_PROXY=1",
    help: "A proxy in front of Ashlog terminates TLS, so any address is allowed",
  },
  version: { type: "boolean", help: "Print the version" },
  help: HELP,
} as const satisfies Record<string, Flag>;

const MCP_FLAGS = {
  url: {
    type: "string",
    value: "url",
    env: "ASHLOG_URL",
    help: "The Ashlog server to forward to (default: http://127.0.0.1:3000)",
  },
  token: {
    type: "string",
    value: "token",
    env: "ASHLOG_TOKEN",
    help: "API token to send (required); the variable keeps it out of process lists",
  },
  run: {
    type: "string",
    value: "id",
    env: "ASHLOG_RUN",
    help: "Run to work in, for an agent token whose run has already started",
  },
  help: HELP,
} as const satisfies Record<string, Flag>;

type Values<T extends Record<string, Flag>> = {
  [K in keyof T]?: (T[K]["type"] extends "boolean" ? boolean : string) | undefined;
};
export type ServeFlags = Values<typeof SERVE_FLAGS>;
export type McpFlags = Values<typeof MCP_FLAGS>;

/** Server settings that have no flag. */
const ENV_ONLY: [name: string, help: string][] = [
  [
    "ASHLOG_PUBLIC_URL",
    "Address for links in notifications and on GitHub (default: host and port)",
  ],
  [
    "ASHLOG_ALLOWED_ORIGINS",
    "Browser origins allowed on /mcp besides this machine, comma-separated",
  ],
  ["ASHLOG_SECRET_KEY", "Key that encrypts stored secrets, instead of the key file"],
  ["ASHLOG_SECRET_<NAME>", "A secret that a channel or GitHub connection names as env:..."],
  ["ASHLOG_GITHUB_API_URL", "GitHub API address (default: https://api.github.com)"],
];

function rows(list: [string, string][]): string {
  const width = Math.max(...list.map(([left]) => left.length));
  return list.map(([left, help]) => `  ${left.padEnd(width)}  ${help}`).join("\n");
}

function flagRows(flags: Record<string, Flag>): string {
  return rows(
    Object.entries(flags).map(([name, flag]) => [
      `${flag.short ? `-${flag.short}, ` : ""}--${name}${flag.value ? ` <${flag.value}>` : ""}`,
      `${flag.help}${flag.env ? ` [${flag.env}]` : ""}`,
    ]),
  );
}

export function serveHelp(): string {
  return `Ashlog: a self-hosted issue tracker for people and AI agents.

Usage: ashlog [flags]
       ashlog mcp [flags]

Commands:
${rows([
  ["ashlog", "Start the server"],
  ["ashlog mcp", 'Give a running server\'s MCP tools over stdio (see "ashlog mcp --help")'],
])}

Flags [and the environment variable that sets the same; the flag wins]:
${flagRows(SERVE_FLAGS)}

Environment variables without a flag:
${rows(ENV_ONLY)}

Default data folder:
${rows([
  ["Linux", "$XDG_DATA_HOME/ashlog, or ~/.local/share/ashlog"],
  ["macOS", "~/Library/Application Support/ashlog"],
  ["Windows", "%LOCALAPPDATA%\\ashlog"],
])}`;
}

export function mcpHelp(): string {
  return `Gives a running Ashlog server's MCP tools over stdio, for clients that only start local processes.

Usage: ashlog mcp [flags]

Flags [and the environment variable that sets the same; the flag wins]:
${flagRows(MCP_FLAGS)}`;
}

/** A command line Ashlog does not understand; the message is one line that points to --help. */
export class UsageError extends Error {}

/** node:util's complaint about a bad command line, cut to its first line and sentence. */
function parse<T extends Record<string, Flag>>(args: string[], flags: T, help: string): Values<T> {
  try {
    return parseArgs({ args, options: flags }).values as Values<T>;
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    if (!code?.startsWith("ERR_PARSE_ARGS_")) throw err;
    const reason = message.split("\n")[0]?.replace(/\. .*/, "").replace(/\.$/, "");
    throw new UsageError(`${reason}. Run "${help}" to see what it takes.`);
  }
}

export type Invocation =
  | { command: "serve"; flags: ServeFlags }
  | { command: "mcp"; flags: McpFlags };

/** Reads the command line after `ashlog`; throws a UsageError for an unknown command or flag. */
export function parseCommand(args: string[]): Invocation {
  const [first, ...rest] = args;
  if (first === "mcp") {
    return { command: "mcp", flags: parse(rest, MCP_FLAGS, "ashlog mcp --help") };
  }
  if (first !== undefined && !first.startsWith("-")) {
    throw new UsageError(`Unknown command '${first}'. Run "ashlog --help" to see what it takes.`);
  }
  return { command: "serve", flags: parse(args, SERVE_FLAGS, "ashlog --help") };
}
