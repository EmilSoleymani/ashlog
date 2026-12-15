import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { api, ok } from "./api.ts";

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

/** How many questions are open on every board, for the sidebar badge. */
export const openQuestionsQuery = queryOptions({
  queryKey: ["questions", "total"],
  queryFn: async () => {
    type Page = InferResponseType<typeof api.questions.$get, 200>;
    return (await ok<Page>(await api.questions.$get({ query: {} }))).total;
  },
});

/** How many agents hold an issue right now, for the sidebar badge. */
export const workingAgentsQuery = queryOptions({
  queryKey: ["roster", "working"],
  queryFn: async () => {
    type Roster = InferResponseType<typeof api.roster.$get, 200>;
    const roster = await ok<Roster>(await api.roster.$get());
    return roster.agents.filter((a) => a.state === "working").length;
  },
});

type IssueRowPage = InferResponseType<(typeof api.boards)[":key"]["issue-rows"]["$get"], 200>;
export type IssueRow = IssueRowPage["rows"][number];

/** A board's List view rows, page after page, narrowed by `q` when given. */
export const issueRowsQuery = (key: string, q: string) =>
  infiniteQueryOptions({
    queryKey: ["boards", key, "issue-rows", q],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      ok<IssueRowPage>(
        await api.boards[":key"]["issue-rows"].$get({
          param: { key },
          query: { ...(q ? { q } : {}), ...(pageParam ? { cursor: pageParam } : {}) },
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
