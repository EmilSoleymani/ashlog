import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, ok } from "./api.ts";

export type TicketType = Issue["type"];

export type Board = InferResponseType<typeof api.boards.$get, 200>["boards"][number];

export const boardsQuery = queryOptions({
  queryKey: ["boards"],
  queryFn: async () => (await ok<{ boards: Board[] }>(await api.boards.$get({ query: {} }))).boards,
});

/** An issue as the API answers it after a create or an update. */
export type Issue = InferResponseType<(typeof api.boards)[":key"]["issues"]["$post"], 201>;

type IssuePage = InferResponseType<(typeof api.boards)[":key"]["issues"]["$get"], 200>;

/** A board's epics, for the sidebar's Epics section. */
export const epicsQuery = (key: string) =>
  queryOptions({
    queryKey: ["boards", key, "epics"],
    queryFn: async () => {
      const page = await ok<IssuePage>(
        await api.boards[":key"].issues.$get({
          param: { key },
          query: { type: "epic", limit: 100 },
        }),
      );
      return page.issues;
    },
  });

type QuestionPage = InferResponseType<typeof api.questions.$get, 200>;
export type QueuedQuestion = QuestionPage["questions"][number];

/** How many questions are open on every board, for the sidebar badge. */
export const openQuestionsQuery = queryOptions({
  queryKey: ["questions", "total"],
  queryFn: async () => (await ok<QuestionPage>(await api.questions.$get({ query: {} }))).total,
});

/** The question queue across boards, page after page, in the core's order. */
export const questionQueueQuery = infiniteQueryOptions({
  queryKey: ["questions", "queue"],
  initialPageParam: undefined as string | undefined,
  queryFn: async ({ pageParam }) =>
    ok<QuestionPage>(await api.questions.$get({ query: pageParam ? { cursor: pageParam } : {} })),
  getNextPageParam: (last) => last.nextCursor ?? undefined,
});

type ReworkPage = InferResponseType<(typeof api)["needs-rework"]["$get"], 200>;
export type ReworkItem = ReworkPage["issues"][number];

/**
 * Every issue that needs rework across boards, page after page. Refetched every
 * 30 seconds, since live updates cover only the open board; the page and the
 * sidebar badge share it, so they agree.
 */
export const reworkQuery = infiniteQueryOptions({
  queryKey: ["needs-rework"],
  initialPageParam: undefined as string | undefined,
  queryFn: async ({ pageParam }) =>
    ok<ReworkPage>(
      await api["needs-rework"].$get({ query: pageParam ? { cursor: pageParam } : {} }),
    ),
  getNextPageParam: (last) => last.nextCursor ?? undefined,
  refetchInterval: 30_000,
});

export type Roster = InferResponseType<typeof api.roster.$get, 200>;
export type RosterEntry = Roster["agents"][number];

/**
 * Every agent run on the roster. Refetched every 30 seconds, since runs report
 * in on their own; the Roster page and the sidebar badge share it, so they agree.
 */
export const rosterQuery = queryOptions({
  queryKey: ["roster"],
  queryFn: async () => (await ok<Roster>(await api.roster.$get())).agents,
  refetchInterval: 30_000,
});

export type PullRequestsInFlight = InferResponseType<
  (typeof api)["pull-requests"]["in-flight"]["$get"],
  200
>;
export type InFlightPullRequest = PullRequestsInFlight["unlinked"][number];

/** Open pull requests on watched repos, by agent. The poller moves them on its own, so it refetches every 30 seconds. */
export const pullRequestsInFlightQuery = queryOptions({
  queryKey: ["pull-requests", "in-flight"],
  queryFn: async () => ok<PullRequestsInFlight>(await api["pull-requests"]["in-flight"].$get()),
  refetchInterval: 30_000,
});

/** The roster entries that hold an issue right now. */
export const working = (agents: RosterEntry[]) => agents.filter((a) => a.state === "working");

/** How many agents hold an issue right now, for the sidebar badge. */
export const workingAgentsQuery = queryOptions({
  ...rosterQuery,
  select: (agents: RosterEntry[]) => working(agents).length,
});

type IssueRowPage = InferResponseType<(typeof api.boards)[":key"]["issue-rows"]["$get"], 200>;
export type IssueRow = IssueRowPage["rows"][number];

/** The List view's filter chips: AND across them, any of the values within one. */
export interface RowFilters {
  type: TicketType[];
  /** Column ids. */
  status: number[];
  /** Epic keys. */
  epic: string[];
}

export const NO_FILTERS: RowFilters = { type: [], status: [], epic: [] };

/** A board's List view rows, page after page, narrowed by `q` and the filters when given. */
export const issueRowsQuery = (key: string, q: string, filters: RowFilters = NO_FILTERS) =>
  infiniteQueryOptions({
    queryKey: ["boards", key, "issue-rows", q, filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      ok<IssueRowPage>(
        await api.boards[":key"]["issue-rows"].$get({
          param: { key },
          query: {
            ...(q ? { q } : {}),
            ...(filters.type.length ? { type: filters.type } : {}),
            ...(filters.status.length ? { status: filters.status.map(String) } : {}),
            ...(filters.epic.length ? { epic: filters.epic } : {}),
            ...(pageParam ? { cursor: pageParam } : {}),
          },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export type Column = Board["columns"][number];

type LabelPage = InferResponseType<(typeof api.boards)[":key"]["labels"]["$get"], 200>;
export type Label = LabelPage["labels"][number];

/** A board's labels by name, archived ones included, for Settings. */
export const labelsQuery = (key: string) =>
  queryOptions({
    queryKey: ["boards", key, "labels"],
    queryFn: async () =>
      (await ok<LabelPage>(await api.boards[":key"].labels.$get({ param: { key } }))).labels,
  });

type ColorPage = InferResponseType<(typeof api)["label-colors"]["$get"], 200>;

/** The named label colours, which never change while the server runs. */
export const labelColorsQuery = queryOptions({
  queryKey: ["label-colors"],
  queryFn: async () => (await ok<ColorPage>(await api["label-colors"].$get())).colors,
  staleTime: Number.POSITIVE_INFINITY,
});

export type IssueDetail = InferResponseType<(typeof api.issues)[":ref"]["$get"], 200>;

/** One issue with its children and links, for the issue view; `ref` is a key or id. */
export const issueQuery = (ref: string) =>
  queryOptions({
    queryKey: ["issues", ref.toUpperCase()],
    queryFn: async () =>
      ok<IssueDetail>(await api.issues[":ref"].$get({ param: { ref: ref.toUpperCase() } })),
  });

type CommentPage = InferResponseType<(typeof api.issues)[":ref"]["comments"]["$get"], 200>;
export type Comment = CommentPage["comments"][number];

/** An issue's comments, oldest first, page after page. */
export const issueCommentsQuery = (ref: string) =>
  infiniteQueryOptions({
    queryKey: ["issues", ref.toUpperCase(), "comments"],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      ok<CommentPage>(
        await api.issues[":ref"].comments.$get({
          param: { ref: ref.toUpperCase() },
          query: pageParam ? { cursor: pageParam } : {},
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

type ActivityPage = InferResponseType<(typeof api.issues)[":ref"]["activity"]["$get"], 200>;
export type Activity = ActivityPage["activity"][number];

/** An issue's history, newest first, page after page. */
export const issueActivityQuery = (ref: string) =>
  infiniteQueryOptions({
    queryKey: ["issues", ref.toUpperCase(), "activity"],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      ok<ActivityPage>(
        await api.issues[":ref"].activity.$get({
          param: { ref: ref.toUpperCase() },
          query: pageParam ? { cursor: pageParam } : {},
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export type BoardView = InferResponseType<(typeof api.boards)[":key"]["board-view"]["$get"], 200>;
export type BoardRow = BoardView["rows"][number];
export type BoardCard = BoardRow["cards"][number];

/** A board's Board view: its columns, one row per epic and the cards in each. */
export const boardViewQuery = (key: string) =>
  queryOptions({
    queryKey: ["boards", key, "board-view"],
    queryFn: async () =>
      ok<BoardView>(await api.boards[":key"]["board-view"].$get({ param: { key } })),
  });

export type IssueTree = InferResponseType<(typeof api.issues)[":ref"]["tree"]["$get"], 200>;
export type TreeRow = IssueTree["children"][number];

/** The children of an issue, each with its own children: an epic page's Tickets view. */
export const issueTreeQuery = (ref: string) =>
  queryOptions({
    queryKey: ["issues", ref.toUpperCase(), "tree"],
    queryFn: async () =>
      ok<IssueTree>(await api.issues[":ref"].tree.$get({ param: { ref: ref.toUpperCase() } })),
  });

type EpicNotePage = InferResponseType<(typeof api.issues)[":ref"]["notes"]["$get"], 200>;
export type EpicNote = EpicNotePage["notes"][number];
export type EpicNoteKind = EpicNote["kind"];

/**
 * Every note on an epic, newest first. All pages are fetched at once: the tab
 * counts need them all, and an epic holds tens of notes, not thousands.
 */
export const epicNotesQuery = (ref: string) =>
  queryOptions({
    queryKey: ["issues", ref.toUpperCase(), "notes"],
    queryFn: async () => {
      const notes: EpicNote[] = [];
      let cursor: string | undefined;
      do {
        const page = await ok<EpicNotePage>(
          await api.issues[":ref"].notes.$get({
            param: { ref: ref.toUpperCase() },
            query: cursor ? { cursor } : {},
          }),
        );
        notes.push(...page.notes);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return notes;
    },
  });
