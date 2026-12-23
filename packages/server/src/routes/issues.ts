import {
  addBlocker,
  addPullRequestLink,
  answerQuestion,
  archiveIssue,
  askQuestion,
  AddBlockerSchema as CoreAddBlockerSchema,
  AnswerQuestionSchema as CoreAnswerQuestionSchema,
  AskQuestionFieldsSchema as CoreAskQuestionFieldsSchema,
  AskQuestionResultSchema as CoreAskQuestionResultSchema,
  ClaimSchema as CoreClaimSchema,
  type ConciseIssueSchema as CoreConciseIssueSchema,
  CreateIssueSchema as CoreCreateIssueSchema,
  CreateIssuesItemSchema as CoreCreateIssuesItemSchema,
  CreateIssuesResultSchema as CoreCreateIssuesResultSchema,
  EditIssueSchema as CoreEditIssueSchema,
  EpicProgressSchema as CoreEpicProgressSchema,
  IssueRowSchema as CoreIssueRowSchema,
  IssueSchema as CoreIssueSchema,
  LinkPullRequestSchema as CoreLinkPullRequestSchema,
  MoveIssueSchema as CoreMoveIssueSchema,
  MoveToBoardSchema as CoreMoveToBoardSchema,
  QuestionSchema as CoreQuestionSchema,
  RowEpicSchema as CoreRowEpicSchema,
  SetParentSchema as CoreSetParentSchema,
  WithdrawQuestionSchema as CoreWithdrawQuestionSchema,
  claimIssue,
  createIssue,
  createIssues,
  type Database,
  editIssue,
  getIssueDetail,
  ListIssueRowsSchema,
  ListIssuesSchema,
  listIssueRows,
  listIssues,
  moveIssue,
  moveToBoard,
  releaseIssue,
  removeBlocker,
  removePullRequestLink,
  restoreIssue,
  setParent,
  withdrawQuestion,
} from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { ErrorSchema, newRouter } from "../errors.ts";
import { PullRequestSchema } from "./pull-requests.ts";

// Shapes come from the core; cloning picks up `.openapi()` (see routes/boards.ts).
const ClaimSchema = CoreClaimSchema.extend({
  id: CoreClaimSchema.shape.id
    .clone()
    .openapi({ description: "The person, or the agent's name", example: "night-loop" }),
  runId: CoreClaimSchema.shape.runId
    .clone()
    .openapi({ description: "The agent's run that holds it; null for a person" }),
  sessionLink: CoreClaimSchema.shape.sessionLink
    .clone()
    .openapi({ description: "The run's session link; null for a person" }),
  since: CoreClaimSchema.shape.since.clone().openapi({ description: "When the claim began" }),
}).openapi("Claim");

export const QuestionSchema = CoreQuestionSchema.extend({
  recommended: CoreQuestionSchema.shape.recommended
    .clone()
    .openapi({ description: "The label of the recommended option" }),
  context: CoreQuestionSchema.shape.context.clone().openapi({ description: "Markdown" }),
  state: CoreQuestionSchema.shape.state
    .clone()
    .openapi({ description: "open until a person answers or withdraws it" }),
  sessionLink: CoreQuestionSchema.shape.sessionLink
    .clone()
    .openapi({ description: "The session link of the agent run that asked; null for a person" }),
}).openapi("Question");

export const IssueSchema = CoreIssueSchema.extend({
  key: CoreIssueSchema.shape.key.clone().openapi({ description: "Issue key", example: "ASH-42" }),
  type: CoreIssueSchema.shape.type.clone().openapi({ description: "Ticket type" }),
  description: CoreIssueSchema.shape.description.clone().openapi({ description: "Markdown" }),
  columnId: CoreIssueSchema.shape.columnId
    .clone()
    .openapi({ description: "The column the issue sits in (its status)" }),
  status: CoreIssueSchema.shape.status.clone().openapi({ description: "The column's name" }),
  rank: CoreIssueSchema.shape.rank
    .clone()
    .openapi({ description: "Orders the column's issues, highest first; compare as strings" }),
  parentKey: CoreIssueSchema.shape.parentKey
    .clone()
    .openapi({ description: "The issue this one sits under, on the same board", example: "ASH-7" }),
  modelTier: CoreIssueSchema.shape.modelTier.clone().openapi({
    description:
      "Effective model tier: the issue's own, else its nearest ancestor's, else the board default",
  }),
  modelTierSource: CoreIssueSchema.shape.modelTierSource.clone().openapi({
    description:
      "set: the issue's own tier; inherited: from its parent chain; board_default: the board's",
  }),
  repos: CoreIssueSchema.shape.repos.clone().openapi({
    description:
      "Effective repos: the issue's own list, else its nearest ancestor's, else the board's default repo. watched is false once the board stops watching one",
  }),
  reposSource: CoreIssueSchema.shape.reposSource.clone().openapi({
    description:
      "set: the issue's own list; inherited: from its parent chain; board_default: the board's default repo; none: the board watches no repos",
  }),
  blocked: CoreIssueSchema.shape.blocked.clone().openapi({
    description: "Computed on every read: some issue it is blocked by is still open",
  }),
  needsRework: CoreIssueSchema.shape.needsRework.clone().openapi({
    description:
      "Computed on every read: changes were requested on an open linked pull request since the last done hand-back",
  }),
  claim: ClaimSchema.nullable().openapi({
    description: "Who holds the issue and since when; null when nobody does",
  }),
  linkedPullRequests: z.array(PullRequestSchema).openapi({
    description:
      "The pull requests in pullRequests as Ashlog last saw them on GitHub, each with its CI rollup",
  }),
  questions: z.array(QuestionSchema).openapi({
    description: "Its questions, oldest first; while any is open, readiness is Needs info",
  }),
  version: CoreIssueSchema.shape.version
    .clone()
    .openapi({ description: "Goes up by one on every change; send it back as if_version" }),
  archivedAt: CoreIssueSchema.shape.archivedAt.clone().openapi({
    description: "When it was archived; null unless it is archived",
  }),
}).openapi("Issue");

// The core checks labels and the recommended option across fields.
const AskQuestionSchema = CoreAskQuestionFieldsSchema.extend({
  recommended: CoreAskQuestionFieldsSchema.shape.recommended
    .clone()
    .openapi({ description: "The label of the option you recommend" }),
  context: CoreAskQuestionFieldsSchema.shape.context
    .clone()
    .openapi({ description: "Markdown background for the person deciding" }),
}).openapi("AskQuestion");
const AskQuestionResultSchema = CoreAskQuestionResultSchema.extend({
  question: QuestionSchema,
  issue: IssueSchema.openapi({ description: "The issue after the question, now Needs info" }),
}).openapi("AskQuestionResult");

const AnswerQuestionSchema = CoreAnswerQuestionSchema.extend({
  option: CoreAnswerQuestionSchema.shape.option
    .clone()
    .openapi({ description: "The label of the option picked (case-insensitive)" }),
  text: CoreAnswerQuestionSchema.shape.text
    .clone()
    .openapi({ description: "Free text, alone or with the option; send option, text or both" }),
  readiness: CoreAnswerQuestionSchema.shape.readiness.clone().openapi({
    description:
      "Only with the last open question's answer: the issue's readiness after it (default ready_for_agent)",
  }),
  recordDecision: CoreAnswerQuestionSchema.shape.recordDecision.clone().openapi({
    description: "Also record the answer as a decided Decision on the issue's epic",
  }),
}).openapi("AnswerQuestion");
const WithdrawQuestionSchema = CoreWithdrawQuestionSchema.extend({
  reason: CoreWithdrawQuestionSchema.shape.reason
    .clone()
    .openapi({ description: "Why the question no longer needs an answer" }),
}).openapi("WithdrawQuestion");
const QuestionResultSchema = z
  .object({ question: QuestionSchema, issue: IssueSchema })
  .openapi("QuestionResult");

const CreateIssueSchema = CoreCreateIssueSchema.extend({
  description: CoreCreateIssueSchema.shape.description.clone().openapi({ description: "Markdown" }),
  columnId: CoreCreateIssueSchema.shape.columnId.clone().openapi({
    description:
      "The column (status) it starts in, on this board; when left out, the board's first Backlog column, or its first Todo column when it has none",
  }),
}).openapi("CreateIssue");

const CreateIssuesItemSchema = CoreCreateIssuesItemSchema.extend({
  description: CoreCreateIssuesItemSchema.shape.description
    .clone()
    .openapi({ description: "Markdown" }),
  ref: CoreCreateIssuesItemSchema.shape.ref.clone().openapi({
    description:
      "A temporary ref other items in this call can name as parent or blocker; it must not look like an issue key or id",
    example: "api",
  }),
  parent: CoreCreateIssuesItemSchema.shape.parent.clone().openapi({
    description: "Another item's ref, or an existing issue's key or id on this board",
    example: "ASH-7",
  }),
  blockedBy: CoreCreateIssuesItemSchema.shape.blockedBy.clone().openapi({
    description: "Other items' refs, or existing issues' keys or ids on any board",
    example: ["api", "GAME-3"],
  }),
}).openapi("CreateIssuesItem");
// The core refuses 0 or more than 50 items with an error naming the limit.
export const CreateIssuesSchema = z
  .object({
    issues: z
      .array(CreateIssuesItemSchema)
      .min(1)
      .max(50)
      .openapi({ description: "1 to 50 issues, created in one all-or-nothing call" }),
  })
  .openapi("CreateIssues");
export const CreateIssuesResultSchema = CoreCreateIssuesResultSchema.extend({
  created: CoreCreateIssuesResultSchema.shape.created.clone().openapi({
    description: "Each item's new key and its ref (null without one), in the order sent",
  }),
}).openapi("CreateIssuesResult");

const E = CoreEditIssueSchema.shape;
/** Every change PATCH /issues/{ref} and the update_issue tool make in one call. */
export const EditIssueSchema = CoreEditIssueSchema.extend({
  readiness: E.readiness.clone().openapi({
    description: "Whether and by whom the issue can be picked up; a closed issue's cannot change",
  }),
  modelTier: E.modelTier.clone().openapi({
    description: "The issue's own model tier; null clears it so it inherits again",
  }),
  columnId: E.columnId.clone().openapi({
    description: "The column to move to (its status); with only position, its own column",
  }),
  position: E.position.clone().openapi({
    description:
      'Where in the column: "top", "bottom", { "before": key } or { "after": key }. Top when a columnId comes without one',
    example: "top",
  }),
  parent: E.parent.clone().openapi({
    description: "The new parent's key or id, or null to clear it",
    example: "ASH-7",
  }),
  addLabels: E.addLabels.clone().openapi({
    description: "Labels of the issue's board to attach, by name or id",
    example: ["ui"],
  }),
  removeLabels: E.removeLabels.clone().openapi({
    description: "Labels of the issue's board to detach, by name or id",
  }),
  repos: E.repos.clone().openapi({
    description:
      "The issue's own repos, owner/name from the board's watched repos, replacing its list; [] clears it so it inherits again. People only",
    example: ["octo/game"],
  }),
  if_version: E.if_version.clone().openapi({
    description: "Apply only if the issue is still at this version; otherwise 409 conflict",
  }),
}).openapi("EditIssue");

export const ConciseIssueSchema = IssueSchema.pick({
  key: true,
  title: true,
  type: true,
  status: true,
  readiness: true,
  rank: true,
} satisfies Record<keyof typeof CoreConciseIssueSchema.shape, true>).openapi("ConciseIssue");

const EpicProgressSchema = CoreEpicProgressSchema.extend({
  total: CoreEpicProgressSchema.shape.total
    .clone()
    .openapi({ description: "Direct children, canceled ones left out" }),
  canceled: CoreEpicProgressSchema.shape.canceled
    .clone()
    .openapi({ description: "Direct children that are Canceled, which total leaves out" }),
  byCategory: CoreEpicProgressSchema.shape.byCategory
    .clone()
    .openapi({ description: "Direct children per status category; never sub-issues" }),
}).openapi("EpicProgress");

const LinkedIssueSchema = ConciseIssueSchema.extend({
  open: z.boolean().openapi({ description: "False once it is closed (Done or Canceled)" }),
}).openapi("LinkedIssue");

export const AddBlockerSchema = CoreAddBlockerSchema.extend({
  blocker: CoreAddBlockerSchema.shape.blocker.clone().openapi({
    description: "The blocking issue's key or id, on any board",
    example: "GAME-3",
  }),
}).openapi("AddBlocker");

export const LinkPullRequestSchema = CoreLinkPullRequestSchema.extend({
  url: CoreLinkPullRequestSchema.shape.url.clone().openapi({
    description: "The pull request's URL, on a repo the issue's board watches",
    example: "https://github.com/octo/game/pull/12",
  }),
}).openapi("LinkPullRequest");

export const IssueDetailSchema = IssueSchema.extend({
  children: z
    .array(ConciseIssueSchema)
    .openapi({ description: "The issues directly under this one, in key order" }),
  epicProgress: EpicProgressSchema.nullable().openapi({
    description: "Epic progress for an epic; null for any other ticket type",
  }),
  blockedBy: z
    .array(LinkedIssueSchema)
    .openapi({ description: "The issues it is blocked by, open or closed, in key order" }),
  blocks: z
    .array(LinkedIssueSchema)
    .openapi({ description: "The issues blocked by it, in key order" }),
}).openapi("IssueDetail");

const SetParentSchema = CoreSetParentSchema.extend({
  parent: CoreSetParentSchema.shape.parent.clone().openapi({
    description: "The new parent's key or id, or null to clear it",
    example: "ASH-7",
  }),
  if_version: CoreSetParentSchema.shape.if_version.clone().openapi({
    description: "Apply only if the issue is still at this version; otherwise 409 conflict",
  }),
}).openapi("SetParent");

export const IssuePageSchema = z
  .object({
    issues: z.array(z.union([ConciseIssueSchema, IssueSchema])).openapi({
      description: "Column by column left to right, highest rank first; concise unless detail=full",
    }),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Pass as `cursor` for the next page; null on the last page" }),
  })
  .openapi("IssuePage");

const query = (name: string, description: string) => ({
  param: { name, in: "query" as const },
  description,
});
export const ListIssuesQuery = z.object({
  status: ListIssuesSchema.shape.status
    .clone()
    .openapi(query("status", "Only this column (an id)")),
  statusCategory: ListIssuesSchema.shape.statusCategory
    .clone()
    .openapi(query("statusCategory", "Only columns of this status category")),
  type: ListIssuesSchema.shape.type.clone().openapi(query("type", "Only this ticket type")),
  readiness: ListIssuesSchema.shape.readiness
    .clone()
    .openapi(query("readiness", "Only this readiness")),
  modelTier: ListIssuesSchema.shape.modelTier
    .clone()
    .openapi(query("modelTier", "Only issues whose effective model tier is this one")),
  label: ListIssuesSchema.shape.label
    .clone()
    .openapi(query("label", "Only issues with this label; repeat it for several")),
  blocked: ListIssuesSchema.shape.blocked
    .clone()
    .openapi(query("blocked", "true: only Blocked issues; false: only issues that are not")),
  needsRework: ListIssuesSchema.shape.needsRework
    .clone()
    .openapi(
      query("needsRework", "true: only issues that need rework; false: only issues that do not"),
    ),
  labelMatch: ListIssuesSchema.shape.labelMatch
    .clone()
    .openapi(
      query("labelMatch", "all (default): issues with every label given; any: with at least one"),
    ),
  includeArchived: ListIssuesSchema.shape.includeArchived
    .clone()
    .openapi(
      query(
        "includeArchived",
        "true: archived issues are listed too, and an archived board's issues are listed at all",
      ),
    ),
  detail: ListIssuesSchema.shape.detail
    .clone()
    .openapi(
      query("detail", "concise: key, title, type, status, readiness, rank; full: everything"),
    ),
  limit: ListIssuesSchema.shape.limit.clone().openapi(query("limit", "Issues per page, 1-100")),
  cursor: ListIssuesSchema.shape.cursor
    .clone()
    .openapi(query("cursor", "nextCursor of the last page")),
});

const MoveIssueSchema = CoreMoveIssueSchema.extend({
  columnId: CoreMoveIssueSchema.shape.columnId
    .clone()
    .openapi({ description: "The column to move to; the issue's own column when left out" }),
  position: CoreMoveIssueSchema.shape.position.clone().openapi({
    description:
      'Where in the column: "top", "bottom", { "before": key } (just above) or { "after": key } (just below). Default "top"',
    example: { after: "ASH-7" },
  }),
  if_version: CoreMoveIssueSchema.shape.if_version.clone().openapi({
    description: "Apply only if the issue is still at this version; otherwise 409 conflict",
  }),
}).openapi("MoveIssue");

const MoveToBoardSchema = CoreMoveToBoardSchema.extend({
  board: CoreMoveToBoardSchema.shape.board
    .clone()
    .openapi({ description: "The key of the board to move the issue to", example: "GAME" }),
  if_version: CoreMoveToBoardSchema.shape.if_version.clone().openapi({
    description: "Apply only if the issue is still at this version; otherwise 409 conflict",
  }),
}).openapi("MoveToBoard");

const IssueConflictSchema = ErrorSchema.extend({
  current: IssueSchema.openapi({ description: "The issue as it is now" }),
}).openapi("IssueConflict");

const BoardKeyParam = z.object({
  key: z.string().openapi({ param: { name: "key", in: "path" }, example: "ASH" }),
});

const IssueRefParam = z.object({
  ref: z.string().openapi({
    param: { name: "ref", in: "path" },
    description: "An issue key (case-insensitive) or id",
    example: "ASH-42",
  }),
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ErrorSchema, description);
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});

const createIssueRoute = createRoute({
  method: "post",
  path: "/boards/{key}/issues",
  summary:
    "Create an issue (Needs triage, at the bottom of the board's first Backlog column, else its first Todo column), optionally under a parent",
  request: { params: BoardKeyParam, body: body(CreateIssueSchema) },
  responses: {
    201: json(IssueSchema, "The new issue"),
    400: error("Invalid title, description or ticket type (validation_failed)"),
    404: error("No board has this key, or no such parent issue"),
    409: error("The parent breaks the three-level hierarchy (hierarchy_invalid)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const createIssuesRoute = createRoute({
  method: "post",
  path: "/boards/{key}/issues/bulk",
  summary:
    "Create 1 to 50 issues in one all-or-nothing call; items can be each other's parent or blocker through temporary refs",
  request: { params: BoardKeyParam, body: body(CreateIssuesSchema) },
  responses: {
    201: json(CreateIssuesResultSchema, "The new keys, mapped to the items' refs"),
    400: error("0 or more than 50 items, or an invalid item (validation_failed)"),
    404: error("No board has this key, or an item names an issue that does not exist"),
    409: error("An item breaks the hierarchy or forms a parent or blocker cycle"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const listIssuesRoute = createRoute({
  method: "get",
  path: "/boards/{key}/issues",
  summary: "List a board's issues, filtered, 25 a page",
  request: { params: BoardKeyParam, query: ListIssuesQuery },
  responses: {
    200: json(IssuePageSchema, "A page of issues"),
    400: error("Invalid filter, limit or cursor (validation_failed)"),
    404: error("No board has this key"),
  },
});

const RowEpicSchema = CoreRowEpicSchema.extend({}).openapi("RowEpic");
const IssueRowSchema = IssueSchema.pick({
  key: true,
  type: true,
  title: true,
  status: true,
  statusCategory: true,
  rank: true,
  parentKey: true,
  blocked: true,
  needsRework: true,
  claim: true,
  linkedPullRequests: true,
})
  .extend({
    blockedBy: CoreIssueRowSchema.shape.blockedBy.clone().openapi({
      description: "Keys of the open issues it is blocked by; empty unless it is Blocked",
    }),
    epic: RowEpicSchema.nullable().openapi({
      description: "The epic it sits under (itself for an epic); null in the No epic group",
    }),
    claimHarness: CoreIssueRowSchema.shape.claimHarness.clone().openapi({
      description: "The harness of the agent run that holds it; null unless an agent does",
      example: "claude-code",
    }),
  })
  .openapi("IssueRow");

const IssueRowPageSchema = z
  .object({
    rows: z.array(IssueRowSchema).openapi({
      description:
        "Grouped by epic (epics by rank, each epic first in its group, No epic last), then highest rank first",
    }),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Pass as `cursor` for the next page; null on the last page" }),
  })
  .openapi("IssueRowPage");

const ListIssueRowsQuery = z.object({
  q: ListIssueRowsSchema.shape.q
    .clone()
    .openapi(
      query(
        "q",
        "An issue key (an old one too) or text in titles, case-insensitive; a matching epic brings its whole group",
      ),
    ),
  type: ListIssueRowsSchema.shape.type
    .clone()
    .openapi(query("type", "Only issues of this ticket type; repeat it for several (any of them)")),
  status: ListIssueRowsSchema.shape.status
    .clone()
    .openapi(
      query("status", "Only issues in this column (by id); repeat it for several (any of them)"),
    ),
  epic: ListIssueRowsSchema.shape.epic
    .clone()
    .openapi(
      query(
        "epic",
        "Only this epic's group (the epic and its issues), by key; repeat it for several. A key that is not an epic on this board matches nothing",
      ),
    ),
  needsRework: ListIssueRowsSchema.shape.needsRework
    .clone()
    .openapi(
      query("needsRework", "true: only issues that need rework; false: only issues that do not"),
    ),
  limit: ListIssueRowsSchema.shape.limit.clone().openapi(query("limit", "Rows per page, 1-100")),
  cursor: ListIssueRowsSchema.shape.cursor
    .clone()
    .openapi(query("cursor", "nextCursor of the last page, with the same q and filters")),
});

const listIssueRowsRoute = createRoute({
  method: "get",
  path: "/boards/{key}/issue-rows",
  summary:
    "The board's List view: issues grouped by epic, with blocked, blockers and claim, 25 a page",
  description:
    "One call fills a page of the List view: each row carries its parent, whether it is " +
    "Blocked and by which open issues, its claim and its epic. Archived issues stay hidden. " +
    "type, status and epic filter on top of q: AND across filters, any of the values within one.",
  request: { params: BoardKeyParam, query: ListIssueRowsQuery },
  responses: {
    200: json(IssueRowPageSchema, "A page of rows"),
    400: error("Invalid q, type, status, epic, limit or cursor (validation_failed)"),
    404: error("No board has this key"),
  },
});

const moveIssueRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/move",
  summary: "Move an issue to a column and a place in it (its status and rank)",
  request: { params: IssueRefParam, body: body(MoveIssueSchema) },
  responses: {
    200: json(IssueSchema, "The moved issue"),
    400: error("Invalid position, or the anchor issue is not in the target column"),
    404: error("No such issue, anchor issue or column on the issue's board"),
    409: json(IssueConflictSchema, "if_version does not match (conflict); `current` is the issue"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const moveToBoardRoute = createRoute({
  method: "put",
  path: "/issues/{ref}/board",
  summary:
    "Move an issue and its descendants to another board; each gets a new key, old keys stay as aliases",
  request: { params: IssueRefParam, body: body(MoveToBoardSchema) },
  responses: {
    200: json(IssueSchema, "The moved issue with its new key; on its own board, unchanged"),
    400: error("Invalid body (validation_failed)"),
    404: error("No such issue or board"),
    409: json(
      z.union([IssueConflictSchema, ErrorSchema]),
      "hierarchy_invalid (it has a parent: move the parent instead), column_category_required (the board has no column in a moved issue's status category), or an if_version conflict (`current` is the issue)",
    ),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const getIssueRoute = createRoute({
  method: "get",
  path: "/issues/{ref}",
  summary: "Get an issue by its key or id, with its children and, for an epic, epic progress",
  request: { params: IssueRefParam },
  responses: {
    200: json(IssueDetailSchema, "The issue"),
    404: error("No issue has this key or id"),
  },
});

const updateIssueRoute = createRoute({
  method: "patch",
  path: "/issues/{ref}",
  summary:
    "Change an issue's fields, column, parent, labels and repos in one all-or-nothing call; only the fields sent change",
  request: { params: IssueRefParam, body: body(EditIssueSchema) },
  responses: {
    200: json(IssueSchema, "The updated issue"),
    400: error(
      "Invalid field, or a position next to an issue outside the target column (validation_failed); a repo the board does not watch (repo_not_watched)",
    ),
    404: error("No such issue, parent, column on the issue's board, or label"),
    409: json(
      z.union([IssueConflictSchema, ErrorSchema]),
      "if_version does not match (conflict; `current` is the issue), a readiness change on a closed issue (issue_closed), leaving Needs info while a question is open (questions_open), hierarchy_invalid, parent_cycle, label_archived or label_other_board",
    ),
    403: error(
      "An agent token outside its held issue (outside_held_issue), or an agent setting repos (person_only)",
    ),
  },
});

const setParentRoute = createRoute({
  method: "put",
  path: "/issues/{ref}/parent",
  summary: "Set or clear an issue's parent (same board, three levels at most)",
  request: { params: IssueRefParam, body: body(SetParentSchema) },
  responses: {
    200: json(IssueSchema, "The issue with its new parent"),
    400: error("Invalid body (validation_failed)"),
    404: error("No such issue or parent"),
    409: json(
      ErrorSchema.extend({
        current: IssueSchema.optional().openapi({ description: "On a conflict: the issue now" }),
      }).openapi("SetParentConflict"),
      "hierarchy_invalid (an epic, another board, or below a sub-issue), parent_cycle (the path is in the message), or an if_version conflict (`current` is the issue)",
    ),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const archiveIssueRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/archive",
  summary: "Archive an issue: it leaves lists but keeps its key, parent, children and links",
  request: { params: IssueRefParam },
  responses: {
    200: json(IssueSchema, "The archived issue; archiving it again changes nothing"),
    404: error("No issue has this key or id"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const restoreIssueRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/restore",
  summary: "Restore an archived issue",
  request: { params: IssueRefParam },
  responses: {
    200: json(IssueSchema, "The restored issue; restoring it again changes nothing"),
    404: error("No issue has this key or id"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const claimIssueRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/claim",
  summary:
    "Claim an issue as a person, or take over an agent's claim; it moves to the first In progress column",
  request: { params: IssueRefParam },
  responses: {
    200: json(IssueSchema, "The claimed issue; claiming one you hold changes nothing"),
    403: error("An agent token (person_only): agents get work with claim next"),
    404: error("No issue has this key or id"),
    409: error(
      "issue_claimed (another person holds it), issue_closed, or column_category_required (the board has no In progress column)",
    ),
  },
});

const releaseIssueRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/release",
  summary:
    "Release a claim: your own just ends; an agent's is a send-back (to Todo, Needs triage after two in a row)",
  request: { params: IssueRefParam },
  responses: {
    200: json(IssueSchema, "The issue, no longer claimed"),
    403: error("An agent token (person_only): agents end a claim with a hand back"),
    404: error("No issue has this key or id"),
    409: error("issue_not_claimed, or issue_claimed (another person holds it)"),
  },
});

const askQuestionRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/questions",
  summary: "Ask a person's decision on an issue; its readiness becomes Needs info",
  description:
    "Two to four options, each a label and what happens if picked, the label of the " +
    "recommended one with a reason, and Markdown context. People ask on any open issue; " +
    "an agent asks only by handing back the issue its run holds with outcome needs_person.",
  request: { params: IssueRefParam, body: body(AskQuestionSchema) },
  responses: {
    201: json(AskQuestionResultSchema, "The question, and the issue now in Needs info"),
    400: error("Bad question, options, recommended option or reason (validation_failed)"),
    403: error("An agent token (person_only): agents ask in a needs_person hand-back"),
    404: error("No issue has this key or id"),
    409: error("The issue is closed (issue_closed)"),
  },
});

const QuestionIdParam = z.object({
  id: z.coerce
    .number()
    .int()
    .openapi({ param: { name: "id", in: "path" }, description: "The question's id", example: 3 }),
});

const answerQuestionRoute = createRoute({
  method: "post",
  path: "/questions/{id}/answer",
  summary: "Answer an open question with one of its options, free text or both",
  description:
    "The answer shows on the issue as your comment. Answering the last open question sets the " +
    "issue's readiness to Ready for agent (an unclaimed issue In progress returns to the top of " +
    "Todo), or the readiness you pick; after a withdrawal left it in Needs triage it stays there " +
    "unless you pick. The next claim next returns the answered questions with the issue.",
  request: { params: QuestionIdParam, body: body(AnswerQuestionSchema) },
  responses: {
    200: json(QuestionResultSchema, "The answered question and its issue"),
    400: error(
      "Neither option nor text, an unknown option, or readiness while other questions are open (validation_failed)",
    ),
    403: error("An agent token (person_only)"),
    404: error("No question has this id"),
    409: error(
      "Already answered or withdrawn (question_closed), recordDecision on an issue with no epic (not_an_epic), or readiness on a closed issue (issue_closed)",
    ),
  },
});

const withdrawQuestionRoute = createRoute({
  method: "post",
  path: "/questions/{id}/withdraw",
  summary: "Withdraw an open question with a reason; the issue drops to Needs triage",
  request: { params: QuestionIdParam, body: body(WithdrawQuestionSchema) },
  responses: {
    200: json(QuestionResultSchema, "The withdrawn question and its issue"),
    400: error("No reason (validation_failed)"),
    403: error("An agent token (person_only)"),
    404: error("No question has this id"),
    409: error("Already answered or withdrawn (question_closed)"),
  },
});

const BlockerParams = IssueRefParam.extend({
  blocker: z.string().openapi({
    param: { name: "blocker", in: "path" },
    description: "The blocking issue's key or id",
    example: "GAME-3",
  }),
});

const addBlockerRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/blocked-by",
  summary: "Record that an issue is blocked by another, on any board",
  request: { params: IssueRefParam, body: body(AddBlockerSchema) },
  responses: {
    200: json(IssueSchema, "The issue, with Blocked recomputed; an existing link changes nothing"),
    400: error("Invalid body (validation_failed)"),
    404: error("No such issue or blocker"),
    409: error(
      "link_cycle (the path is in the message) or link_invalid (one sits under the other)",
    ),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const removeBlockerRoute = createRoute({
  method: "delete",
  path: "/issues/{ref}/blocked-by/{blocker}",
  summary: "Remove a blocked-by link",
  request: { params: BlockerParams },
  responses: {
    200: json(IssueSchema, "The issue, with Blocked recomputed"),
    404: error("No such issue, or it is not blocked by that issue"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
  },
});

const PullRequestParams = IssueRefParam.extend({
  owner: z.string().openapi({ param: { name: "owner", in: "path" }, example: "octo" }),
  name: z.string().openapi({ param: { name: "name", in: "path" }, example: "game" }),
  number: z.string().openapi({ param: { name: "number", in: "path" }, example: "12" }),
});

const linkPullRequestRoute = createRoute({
  method: "post",
  path: "/issues/{ref}/pull-requests",
  summary: "Link a GitHub pull request to an issue by hand",
  request: { params: IssueRefParam, body: body(LinkPullRequestSchema) },
  responses: {
    200: json(IssueSchema, "The issue with its pull requests; an existing link changes nothing"),
    400: error(
      "Not a pull request URL (validation_failed), or on a repo the board does not watch (repo_not_watched)",
    ),
    403: error("An agent token outside its held issue (outside_held_issue)"),
    404: error("No such issue"),
  },
});

const unlinkPullRequestRoute = createRoute({
  method: "delete",
  path: "/issues/{ref}/pull-requests/{owner}/{name}/{number}",
  summary: "Remove a pull request's link to an issue; nothing automatic links it again",
  request: { params: PullRequestParams },
  responses: {
    200: json(IssueSchema, "The issue with the pull requests left"),
    400: error("Not a pull request's owner, name and number (validation_failed)"),
    403: error("An agent token outside its held issue (outside_held_issue)"),
    404: error("No such issue, or the pull request is not linked to it"),
  },
});

export function issueRoutes(db: Database) {
  return newRouter()
    .openapi(createIssueRoute, (c) =>
      c.json(createIssue(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 201),
    )
    .openapi(createIssuesRoute, (c) =>
      c.json(createIssues(db, c.get("actor"), c.req.valid("param").key, c.req.valid("json")), 201),
    )
    .openapi(listIssuesRoute, (c) =>
      c.json(listIssues(db, c.req.valid("param").key, c.req.valid("query")), 200),
    )
    .openapi(listIssueRowsRoute, (c) =>
      c.json(listIssueRows(db, c.req.valid("param").key, c.req.valid("query")), 200),
    )
    .openapi(getIssueRoute, (c) => c.json(getIssueDetail(db, c.req.valid("param").ref), 200))
    .openapi(setParentRoute, (c) =>
      c.json(setParent(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    )
    .openapi(addBlockerRoute, (c) =>
      c.json(addBlocker(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    )
    .openapi(removeBlockerRoute, (c) => {
      const { ref, blocker } = c.req.valid("param");
      return c.json(removeBlocker(db, c.get("actor"), ref, blocker), 200);
    })
    .openapi(linkPullRequestRoute, (c) =>
      c.json(
        addPullRequestLink(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")),
        200,
      ),
    )
    .openapi(unlinkPullRequestRoute, (c) => {
      const { ref, owner, name, number } = c.req.valid("param");
      const url = `https://github.com/${owner}/${name}/pull/${number}`;
      return c.json(removePullRequestLink(db, c.get("actor"), ref, { url }), 200);
    })
    .openapi(archiveIssueRoute, (c) =>
      c.json(archiveIssue(db, c.get("actor"), c.req.valid("param").ref), 200),
    )
    .openapi(restoreIssueRoute, (c) =>
      c.json(restoreIssue(db, c.get("actor"), c.req.valid("param").ref), 200),
    )
    .openapi(claimIssueRoute, (c) =>
      c.json(claimIssue(db, c.get("actor"), c.req.valid("param").ref), 200),
    )
    .openapi(releaseIssueRoute, (c) =>
      c.json(releaseIssue(db, c.get("actor"), c.req.valid("param").ref), 200),
    )
    .openapi(askQuestionRoute, (c) =>
      c.json(askQuestion(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 201),
    )
    .openapi(answerQuestionRoute, (c) =>
      c.json(answerQuestion(db, c.get("actor"), c.req.valid("param").id, c.req.valid("json")), 200),
    )
    .openapi(withdrawQuestionRoute, (c) =>
      c.json(
        withdrawQuestion(db, c.get("actor"), c.req.valid("param").id, c.req.valid("json")),
        200,
      ),
    )
    .openapi(moveIssueRoute, (c) =>
      c.json(moveIssue(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    )
    .openapi(moveToBoardRoute, (c) =>
      c.json(moveToBoard(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    )
    .openapi(updateIssueRoute, (c) =>
      c.json(editIssue(db, c.get("actor"), c.req.valid("param").ref, c.req.valid("json")), 200),
    );
}
