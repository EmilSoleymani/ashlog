import {
  type Actor,
  AshlogError,
  agentProtocol,
  createIssues,
  type Database,
  getBoard,
  getIssueDetail,
  listBoards,
  requireRun,
  SearchIssuesSchema,
  searchIssues,
  VERSION,
} from "@ashlog/core";
import {
  type CallToolResult,
  createMcpHandler,
  McpServer,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { BoardSchema } from "./routes/boards.ts";
import {
  CreateIssuesResultSchema,
  CreateIssuesSchema,
  IssueDetailSchema,
} from "./routes/issues.ts";
import { SearchPageSchema } from "./routes/search.ts";

/** Who a token speaks as, for deciding which tools it is shown. */
export type TokenKind = "person" | "read_only" | "agent";

/** What the /mcp route learned from the request's token, handed to the tools. */
export interface McpCaller {
  actor: Actor;
  readOnly: boolean;
  /** The run the request carried in the `Ashlog-Run` header or `run_id` query, if any. */
  run: string | undefined;
}

export function tokenKind({ actor, readOnly }: Pick<McpCaller, "actor" | "readOnly">): TokenKind {
  if (actor.kind === "agent") return "agent";
  return readOnly ? "read_only" : "person";
}

/** Every tool takes an optional run id: how an agent's call carries its run (ADR 0003). */
const RunArg = {
  run_id: z
    .union([z.number().int(), z.string()])
    .optional()
    .describe("Your run's id from start_run (agent tokens only; or send the Ashlog-Run header)"),
};

// biome-ignore lint/suspicious/noExplicitAny: each tool's own input and output types
export type AnyTool = WorkflowTool<any, any>;

interface WorkflowTool<I extends z.ZodObject, O extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
  /** The token kinds that are shown this tool and may call it. */
  kinds: readonly TokenKind[];
  annotations: ToolAnnotations;
  run: (db: Database, actor: Actor, args: z.output<I>) => z.input<O>;
}

const tool = <I extends z.ZodObject, O extends z.ZodType>(t: WorkflowTool<I, O>) => t;

const EVERYONE = ["person", "read_only", "agent"] as const;
const WRITERS = ["person", "agent"] as const;
const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
/** Writes that only add: nothing is overwritten or deleted. */
const ADD: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

/** The workflow tools in the order they are listed (a fixed order helps prompt caching). */
export const WORKFLOW_TOOLS: readonly AnyTool[] = [
  tool({
    name: "list_boards",
    title: "List boards",
    description: "List the boards, oldest first. Archived boards only with includeArchived.",
    input: z.object({
      includeArchived: z.boolean().optional().describe("true: archived boards are listed too"),
    }),
    output: z.object({ boards: z.array(BoardSchema) }),
    kinds: EVERYONE,
    annotations: READ,
    run: (db, _actor, args) => ({
      boards: listBoards(db, { includeArchived: args.includeArchived === true }),
    }),
  }),
  tool({
    name: "get_board",
    title: "Get a board",
    description: "Get one board by its key, with its columns left to right.",
    input: z.object({ key: z.string().describe("The board key, such as ASH") }),
    output: BoardSchema,
    kinds: EVERYONE,
    annotations: READ,
    run: (db, _actor, args) => getBoard(db, args.key),
  }),
  tool({
    name: "search_issues",
    title: "Search issues",
    description:
      "Search issues across boards by words in titles and descriptions, or by key (an exact " +
      "or old key comes first), with the list filters. 25 a page; pass nextCursor as cursor " +
      "for more. Concise unless detail is full.",
    input: SearchIssuesSchema,
    output: SearchPageSchema,
    kinds: EVERYONE,
    annotations: READ,
    run: (db, _actor, args) => searchIssues(db, args),
  }),
  tool({
    name: "get_issue",
    title: "Get an issue",
    description:
      "Get one issue by key (or id) in full, with its children, blockers, the issues it " +
      "blocks and, for an epic, epic progress.",
    input: z.object({ ref: z.string().describe("The issue key, such as ASH-42, or its id") }),
    output: IssueDetailSchema,
    kinds: EVERYONE,
    annotations: READ,
    run: (db, _actor, args) => getIssueDetail(db, args.ref),
  }),
  tool({
    name: "create_issues",
    title: "Create issues",
    description:
      "Create 1 to 50 issues on a board in one all-or-nothing call. Give items a temporary " +
      "ref and name it in other items' parent or blockedBy; existing keys work there too. " +
      "Any invalid item fails the whole call with an error naming it. An agent creates " +
      "issues only under its held issue.",
    input: CreateIssuesSchema.extend({
      board: z.string().describe("The board key, such as ASH"),
    }),
    output: CreateIssuesResultSchema,
    kinds: WRITERS,
    annotations: ADD,
    run: (db, actor, { board, ...input }) => createIssues(db, actor, board, input),
  }),
];

/** A domain failure as a tool result the model can act on (ADR 0010). */
function errorResult(err: AshlogError): CallToolResult {
  const body = err.toBody();
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: { ...body },
  };
}

/** The tools a token of this kind is shown and may call, in list order. */
export function toolsFor(kind: TokenKind, tools: readonly AnyTool[] = WORKFLOW_TOOLS): AnyTool[] {
  return tools.filter((t) => t.kinds.includes(kind));
}

/** One MCP server for one request, listing only the tools the caller's token may use. */
export function mcpServer(db: Database, caller: McpCaller): McpServer {
  const server = new McpServer(
    { name: "ashlog", version: VERSION },
    { instructions: agentProtocol() },
  );
  for (const t of toolsFor(tokenKind(caller))) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.input.extend(RunArg),
        outputSchema: t.output,
        annotations: t.annotations,
      },
      (args: Record<string, unknown>): CallToolResult => {
        const { run_id, ...rest } = args;
        try {
          const actor = requireRun(db, caller.actor, caller.run ?? (run_id as string | number));
          const result = t.run(db, actor, rest);
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (err) {
          if (err instanceof AshlogError) return errorResult(err);
          throw err;
        }
      },
    );
  }
  return server;
}

/** The stateless Streamable HTTP handler behind /mcp; the route has already checked the token. */
export function mcpHandler(db: Database) {
  return createMcpHandler(({ authInfo }) => mcpServer(db, authInfo?.extra as unknown as McpCaller));
}
