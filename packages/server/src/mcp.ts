import {
  type Actor,
  AnswerQuestionSchema,
  AshlogError,
  addBlocker,
  addComment,
  addEpicNote,
  addPullRequestLink,
  agentProtocol,
  answerQuestion,
  archiveIssue,
  ClaimNextResultSchema,
  ClaimNextSchema,
  claimIssue,
  claimNext,
  createBoard,
  createIssues,
  type Database,
  editIssue,
  endRun,
  getBoard,
  getIssueDetail,
  HandBackResultSchema,
  HandBackSchema,
  handBack,
  heartbeat,
  listBoards,
  listWatchedRepos,
  type Notifier,
  QuestionResultSchema,
  RunSchema,
  removeBlocker,
  removePullRequestLink,
  requireRun,
  restoreIssue,
  SearchIssuesSchema,
  StartRunSchema,
  searchIssues,
  startRun,
  VERSION,
  WatchedRepoSchema,
} from "@ashlog/core";
import {
  type CallToolResult,
  createMcpHandler,
  McpServer,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { BoardSchema, CreateBoardSchema } from "./routes/boards.ts";
import { AddCommentSchema, CommentSchema } from "./routes/comments.ts";
import { AddEpicNoteSchema, EpicNoteSchema } from "./routes/epic-notes.ts";
import {
  AddBlockerSchema,
  CreateIssuesResultSchema,
  CreateIssuesSchema,
  EditIssueSchema,
  IssueDetailSchema,
  IssueSchema,
  LinkPullRequestSchema,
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
  /** start_run alone: an agent calls it without a run, since it makes one. */
  startsRun?: true;
  run: (db: Database, actor: Actor, args: z.output<I>, env: ToolEnv) => z.input<O>;
}

/** What tools need beyond the database and the caller. */
export interface ToolEnv {
  /** Sends a hand-back's questions to the board's channels. */
  notifier: Notifier | undefined;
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
/** Writes that set a state: sending the same call again changes nothing more. */
const SET: ToolAnnotations = { ...ADD, idempotentHint: true };
/** Writes that take something away (an archive keeps it, but it leaves every list). */
const REMOVE: ToolAnnotations = { ...SET, destructiveHint: true };

const Ref = z.string().describe("The issue key, such as ASH-42, or its id");
const NO_ARGS = z.object({});

/** The workflow tools in the order they are listed (a fixed order helps prompt caching). */
export const WORKFLOW_TOOLS: readonly AnyTool[] = [
  tool({
    name: "start_run",
    title: "Start a run",
    description:
      "Start a run of your agent with your harness, host, session link and optional model. " +
      "The only call made without a run: send the run_id it returns with every later call " +
      "(the run_id argument or the Ashlog-Run header); each call is a heartbeat.",
    input: StartRunSchema,
    output: RunSchema,
    kinds: ["agent"],
    annotations: ADD,
    startsRun: true,
    run: (db, actor, input) => startRun(db, actor, input),
  }),
  tool({
    name: "heartbeat",
    title: "Heartbeat",
    description:
      "Say your run is still alive during a long silent step. Any other call counts too; " +
      "a run with no call for an hour is stale and after 12 hours dead, losing its claim.",
    input: NO_ARGS,
    output: RunSchema,
    kinds: ["agent"],
    annotations: SET,
    run: (db, actor) => heartbeat(db, actor),
  }),
  tool({
    name: "claim_next",
    title: "Claim the next issue",
    description:
      "Claim the highest-ranked pickable issue on the named boards, rework before fresh " +
      "issues, in one step and move it to In progress; with modelTiers only those tiers, higher tier first, never others. " +
      "The issue carries its repos: where its work happens; you decide which need changes. " +
      "Returns the comments since its last done hand-back, marked new, and the answered " +
      "questions to build on, and for rework the reviews that asked for changes: push to its " +
      "existing pull requests and hand back done again; code nothing_pickable when there is none. One claim per run.",
    input: ClaimNextSchema,
    output: ClaimNextResultSchema,
    kinds: ["agent"],
    annotations: ADD,
    run: (db, actor, input) => claimNext(db, actor, input),
  }),
  tool({
    name: "claim_issue",
    title: "Claim an issue",
    description:
      "Claim an open issue as yourself, or take over an agent's claim on it; it moves to the " +
      "first In progress column. Claiming one you hold changes nothing; another person's " +
      "claim is theirs to release.",
    input: z.object({ ref: Ref }),
    output: IssueSchema,
    kinds: ["person"],
    annotations: REMOVE,
    run: (db, actor, { ref }) => claimIssue(db, actor, ref),
  }),
  tool({
    name: "hand_back",
    title: "Hand back your issue",
    description:
      "End your run's claim, always with a Markdown summary posted as your comment. " +
      "Outcome done: done means every pull request for this issue is open; list them all in " +
      "pullRequests and the issue moves to In review; repos of the issue that got none are " +
      "named in missingRepos. needs_person: with questions (each two " +
      "to four options and a recommended one with a reason) the issue waits in Needs info, " +
      "without them Ready for human; go straight on to claim_next. gave_up: say what you " +
      "tried; the issue returns to Todo, and after two send-backs in a row Needs triage. " +
      "The run stays live.",
    input: HandBackSchema,
    output: HandBackResultSchema,
    kinds: ["agent"],
    annotations: ADD,
    run: (db, actor, input, { notifier }) => handBack(db, actor, input, new Date(), notifier),
  }),
  tool({
    name: "answer",
    title: "Answer a question",
    description:
      "Answer an open question with one of its option labels, free text or both; it shows " +
      "on the issue as your comment. Answering the last open question makes the issue Ready " +
      "for agent, or the readiness you pick. recordDecision also records it as a Decision " +
      "on the issue's epic. get_issue lists an issue's questions with their ids.",
    input: AnswerQuestionSchema.extend({
      question: z.number().int().describe("The question's id"),
    }),
    output: QuestionResultSchema,
    kinds: ["person"],
    annotations: ADD,
    run: (db, actor, { question, ...input }) => answerQuestion(db, actor, question, input),
  }),
  tool({
    name: "end_run",
    title: "End your run",
    description:
      "End your run when you are done; later calls with it fail. Ending a run that still " +
      "holds a claim is a send-back: the issue returns to Todo, so hand it back first.",
    input: NO_ARGS,
    output: RunSchema,
    kinds: ["agent"],
    annotations: REMOVE,
    run: (db, actor) => endRun(db, actor),
  }),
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
    name: "list_watched_repos",
    title: "List a board's watched repos",
    description:
      "List the GitHub repos (owner/name) a board watches, oldest first; isDefault marks its " +
      "default repo; reportCi and ciIgnore show CI reporting. People change them in board settings.",
    input: z.object({ key: z.string().describe("The board key, such as ASH") }),
    output: z.object({ repos: z.array(WatchedRepoSchema) }),
    kinds: EVERYONE,
    annotations: READ,
    run: (db, actor, args) => ({ repos: listWatchedRepos(db, actor, args.key) }),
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
  tool({
    name: "update_issue",
    title: "Update an issue",
    description:
      "Change an issue's type, title, description, readiness, model tier, column and place, " +
      "parent and labels (and, for people only, repos) in one all-or-nothing call; only the " +
      "fields you send change. Pass " +
      "if_version from get_issue to fail with a conflict (and the current issue) if someone " +
      "changed it meanwhile. An agent changes only its held issue and sub-issues its run " +
      "created, and sets readiness and tier only on those sub-issues.",
    input: EditIssueSchema.extend({ ref: Ref }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: SET,
    run: (db, actor, { ref, ...input }) => editIssue(db, actor, ref, input),
  }),
  tool({
    name: "add_blocker",
    title: "Add a blocker",
    description:
      "Record that an issue is blocked by another, on any board. An existing link changes " +
      "nothing. An agent adds only links that involve its held issue.",
    input: AddBlockerSchema.extend({ ref: z.string().describe("The blocked issue's key or id") }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: SET,
    run: (db, actor, { ref, ...input }) => addBlocker(db, actor, ref, input),
  }),
  tool({
    name: "remove_blocker",
    title: "Remove a blocker",
    description:
      "Remove a blocked-by link. An agent removes only links that involve its held issue.",
    input: z.object({
      ref: z.string().describe("The blocked issue's key or id"),
      blocker: z.string().describe("The blocking issue's key or id"),
    }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: REMOVE,
    run: (db, actor, { ref, blocker }) => removeBlocker(db, actor, ref, blocker),
  }),
  tool({
    name: "link_pull_request",
    title: "Link a pull request",
    description:
      "Link a GitHub pull request to an issue by hand, when its branch, title and body do not " +
      "name the issue key. Its repo must be watched by the board. An existing link changes " +
      "nothing. An agent links only on its held issue and sub-issues its run created.",
    input: LinkPullRequestSchema.extend({ ref: Ref }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: SET,
    run: (db, actor, { ref, ...input }) => addPullRequestLink(db, actor, ref, input),
  }),
  tool({
    name: "unlink_pull_request",
    title: "Unlink a pull request",
    description:
      "Remove a pull request's link to an issue, however it was made. It stays removed until " +
      "someone links it by hand. An agent unlinks only on its held issue and sub-issues its " +
      "run created.",
    input: LinkPullRequestSchema.extend({ ref: Ref }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: REMOVE,
    run: (db, actor, { ref, ...input }) => removePullRequestLink(db, actor, ref, input),
  }),
  tool({
    name: "comment",
    title: "Comment on an issue",
    description:
      "Add a Markdown comment to any issue. An agent that finds a problem in an issue it " +
      "does not hold leaves a comment there instead of editing it.",
    input: AddCommentSchema.extend({ ref: Ref }),
    output: CommentSchema,
    kinds: WRITERS,
    annotations: ADD,
    run: (db, actor, { ref, ...input }) => addComment(db, actor, ref, input),
  }),
  tool({
    name: "add_epic_note",
    title: "Add an epic note",
    description:
      "Add a note to an epic: a decision (title, what, why, state), a risk (title, what, " +
      "likelihood, impact, mitigation, state), a learning (title, body) or an update (body " +
      "of at most 250 words, health). relatedIssues lists issue keys. An agent adds notes " +
      "only to the epic of its held issue.",
    input: z.object({
      epic: z.string().describe("The epic's key, such as ASH-1, or its id"),
      note: AddEpicNoteSchema,
    }),
    output: EpicNoteSchema,
    kinds: WRITERS,
    annotations: ADD,
    run: (db, actor, { epic, note }) => addEpicNote(db, actor, epic, note),
  }),
  tool({
    name: "archive_issue",
    title: "Archive an issue",
    description:
      "Archive an issue: it leaves lists but keeps its key, parent, children and links, and " +
      "restore_issue brings it back. An agent archives only its held issue or its own " +
      "sub-issues.",
    input: z.object({ ref: Ref }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: REMOVE,
    run: (db, actor, { ref }) => archiveIssue(db, actor, ref),
  }),
  tool({
    name: "restore_issue",
    title: "Restore an issue",
    description: "Restore an archived issue.",
    input: z.object({ ref: Ref }),
    output: IssueSchema,
    kinds: WRITERS,
    annotations: SET,
    run: (db, actor, { ref }) => restoreIssue(db, actor, ref),
  }),
  tool({
    name: "create_board",
    title: "Create a board",
    description:
      "Create a board with a key (2-10 capitals and digits, starting with a letter) and a " +
      "name, with the default columns.",
    input: CreateBoardSchema,
    output: BoardSchema,
    kinds: ["person"],
    annotations: ADD,
    run: (db, actor, input) => createBoard(db, actor, input),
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
export function mcpServer(db: Database, caller: McpCaller, env: ToolEnv): McpServer {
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
        inputSchema: t.startsRun ? t.input : t.input.extend(RunArg),
        outputSchema: t.output,
        annotations: t.annotations,
      },
      (args: Record<string, unknown>): CallToolResult => {
        const { run_id, ...rest } = args;
        try {
          const actor = t.startsRun
            ? caller.actor
            : requireRun(db, caller.actor, caller.run ?? (run_id as string | number));
          const result = t.run(db, actor, rest, env);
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
export function mcpHandler(db: Database, notifier?: Notifier) {
  return createMcpHandler(({ authInfo }) =>
    mcpServer(db, authInfo?.extra as unknown as McpCaller, { notifier }),
  );
}
