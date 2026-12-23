import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { AppShell } from "./components/app-shell.tsx";
import { GitHubAppReturn } from "./components/github-app.tsx";
import { isSignedOut } from "./lib/api.ts";
import { filtersOf, validateListSearch } from "./lib/list-search.ts";
import { boardsQuery } from "./lib/queries.ts";
import { safeRedirect, sessionQuery } from "./lib/session.ts";
import { BoardPage } from "./routes/board.tsx";
import { EPIC_TABS, EpicPage, EpicsPage, type EpicTab } from "./routes/epics.tsx";
import { IssueList } from "./routes/issue-list.tsx";
import { NeedsRework } from "./routes/needs-rework.tsx";
import { NotFound } from "./routes/not-found.tsx";
import { BoardNotFound, NoBoards } from "./routes/placeholder.tsx";
import { PullRequestsInFlight } from "./routes/pull-requests.tsx";
import { Questions } from "./routes/questions.tsx";
import { Roster } from "./routes/roster.tsx";
import { Settings } from "./routes/settings.tsx";
import { SignIn } from "./routes/sign-in.tsx";

export interface RouterContext {
  queryClient: QueryClient;
}

const SIGN_IN_PATH = "/sign-in";

/**
 * Every page but sign-in needs a browser session, unknown addresses included:
 * signed-out visitors go to sign-in and come back here afterwards.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  beforeLoad: async ({ context, location }) => {
    if (location.pathname === SIGN_IN_PATH) return;
    try {
      await context.queryClient.ensureQueryData(sessionQuery);
    } catch (err) {
      if (isSignedOut(err)) {
        throw redirect({ to: SIGN_IN_PATH, search: { redirect: location.href } });
      }
      throw err;
    }
  },
  component: Outlet,
  notFoundComponent: NotFound,
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SIGN_IN_PATH,
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === "string" ? { redirect: search.redirect } : {},
  beforeLoad: async ({ context, search }) => {
    // Already signed in: go straight on.
    const signedIn = await context.queryClient
      .ensureQueryData(sessionQuery)
      .then(() => true)
      .catch(() => false);
    if (signedIn) throw redirect({ href: safeRedirect(search.redirect) });
  },
  component: function SignInPage() {
    return <SignIn redirect={signInRoute.useSearch().redirect} />;
  },
});

/** Every signed-in page sits inside the app shell. */
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "shell",
  component: AppShell,
});

/** Home opens the last board visited, else the first; with none, it offers to make one. */
const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  beforeLoad: async ({ context }) => {
    const boards = await context.queryClient.ensureQueryData(boardsQuery);
    const last = globalThis.localStorage?.getItem("ashlog-board");
    const board = boards.find((b) => b.key === last) ?? boards[0];
    if (board) throw redirect({ to: "/b/$key/list", params: { key: board.key } });
  },
  component: NoBoards,
});

const boardRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/b/$key",
  component: function BoardPage() {
    const { key } = boardRoute.useParams();
    const boards = useQuery(boardsQuery);
    if (boards.data && !boards.data.some((b) => b.key === key))
      return <BoardNotFound boardKey={key} />;
    return <Outlet />;
  },
});

const boardIndexRoute = createRoute({
  getParentRoute: () => boardRoute,
  path: "/",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/b/$key/list", params });
  },
});

/**
 * The issue list. `issue` names the issue open in the issue view: in the side
 * panel, or in the modal when `modal` is set. Both make the view linkable, and
 * the filter chips live in `type`, `status` and `epic` so a filtered list is too.
 */
const listRoute = createRoute({
  getParentRoute: () => boardRoute,
  path: "list",
  staticData: { crumb: "List" },
  validateSearch: validateListSearch,
  component: function ListPage() {
    const { key } = listRoute.useParams();
    const search = listRoute.useSearch();
    // Keyed by board so switching boards starts with an empty search.
    return (
      <IssueList
        key={key}
        boardKey={key}
        issue={search.issue}
        modal={search.modal ?? false}
        filters={filtersOf(search)}
      />
    );
  },
});

/** The Board view; `issue` names the issue open in the modal over it. */
const boardViewRoute = createRoute({
  getParentRoute: () => boardRoute,
  path: "board",
  staticData: { crumb: "Board" },
  validateSearch: (search: Record<string, unknown>): { issue?: string } =>
    typeof search.issue === "string" ? { issue: search.issue.toUpperCase() } : {},
  component: function BoardViewPage() {
    const { key } = boardViewRoute.useParams();
    const { issue } = boardViewRoute.useSearch();
    return <BoardPage key={key} boardKey={key} issue={issue} />;
  },
});

/** The question queue across boards; `issue` names the issue open in the modal over it. */
const questionsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "questions",
  staticData: { crumb: "Questions" },
  validateSearch: (search: Record<string, unknown>): { issue?: string } =>
    typeof search.issue === "string" ? { issue: search.issue.toUpperCase() } : {},
  component: function QuestionsPage() {
    const { issue } = questionsRoute.useSearch();
    const navigate = questionsRoute.useNavigate();
    return <Questions issue={issue} onCloseIssue={() => navigate({ search: {} })} />;
  },
});

/** The Needs rework view across boards; `issue` names the issue open in the modal over it. */
const needsReworkRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "needs-rework",
  staticData: { crumb: "Needs rework" },
  validateSearch: (search: Record<string, unknown>): { issue?: string } =>
    typeof search.issue === "string" ? { issue: search.issue.toUpperCase() } : {},
  component: function NeedsReworkPage() {
    const { issue } = needsReworkRoute.useSearch();
    const navigate = needsReworkRoute.useNavigate();
    return <NeedsRework issue={issue} onCloseIssue={() => navigate({ search: {} })} />;
  },
});

const epicsRoute = createRoute({
  getParentRoute: () => boardRoute,
  path: "epics",
  staticData: { crumb: "Epics" },
  component: function EpicsView() {
    const { key } = epicsRoute.useParams();
    return <EpicsPage key={key} boardKey={key} />;
  },
});

/** An epic's page; `tab` is the active view and `issue` names a ticket open in the modal. */
const epicRoute = createRoute({
  getParentRoute: () => boardRoute,
  path: "epics/$epic",
  staticData: { crumb: "Epics" },
  validateSearch: (search: Record<string, unknown>): { tab?: EpicTab; issue?: string } => ({
    ...(EPIC_TABS.includes(search.tab as EpicTab) ? { tab: search.tab as EpicTab } : {}),
    ...(typeof search.issue === "string" ? { issue: search.issue.toUpperCase() } : {}),
  }),
  component: function EpicView() {
    const { key, epic } = epicRoute.useParams();
    const { tab, issue } = epicRoute.useSearch();
    return (
      <EpicPage key={epic} boardKey={key} epicKey={epic} tab={tab ?? "tickets"} issue={issue} />
    );
  },
});

const rosterRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "roster",
  staticData: { crumb: "Roster" },
  component: Roster,
});

const pullRequestsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "pull-requests",
  staticData: { crumb: "PRs in flight" },
  component: PullRequestsInFlight,
});

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "settings",
  staticData: { crumb: "Settings" },
  validateSearch: (search: Record<string, unknown>): { board?: string; new?: boolean } => ({
    ...(typeof search.board === "string" ? { board: search.board } : {}),
    ...(search.new === true || search.new === "true" ? { new: true } : {}),
  }),
  component: function SettingsPage() {
    const { board, new: focusNew } = settingsRoute.useSearch();
    return <Settings board={board} focusNew={focusNew === true} />;
  },
});

/** Where GitHub sends the browser back after creating or installing a GitHub App. */
const githubAppRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "settings/github-app",
  staticData: { crumb: "Settings" },
  validateSearch: (
    search: Record<string, unknown>,
  ): { code?: string; state?: string; installation_id?: string } => ({
    ...(typeof search.code === "string" ? { code: search.code } : {}),
    ...(typeof search.state === "string" ? { state: search.state } : {}),
    ...(search.installation_id !== undefined
      ? { installation_id: String(search.installation_id) }
      : {}),
  }),
  component: function GitHubAppPage() {
    const { code, state, installation_id } = githubAppRoute.useSearch();
    return (
      <GitHubAppReturn
        {...(code ? { code } : {})}
        {...(state ? { state } : {})}
        installed={installation_id !== undefined}
      />
    );
  },
});

const routeTree = rootRoute.addChildren([
  signInRoute,
  shellRoute.addChildren([
    homeRoute,
    boardRoute.addChildren([boardIndexRoute, listRoute, boardViewRoute, epicsRoute, epicRoute]),
    questionsRoute,
    needsReworkRoute,
    rosterRoute,
    pullRequestsRoute,
    settingsRoute,
    githubAppRoute,
  ]),
]);

export function makeRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent" });
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** The page's name in the breadcrumbs. */
    crumb?: string;
  }
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
