import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useMatches, useNavigate, useParams } from "@tanstack/react-router";
import {
  CircleHelp,
  Columns3,
  GitPullRequest,
  Layers,
  List,
  type LucideIcon,
  MessageCircleQuestion,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Search,
  Settings,
  Sun,
  Users,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useLiveUpdates } from "@/lib/live.ts";
import {
  type Board,
  boardsQuery,
  epicsQuery,
  openQuestionsQuery,
  reworkQuery,
  workingAgentsQuery,
} from "@/lib/queries.ts";
import { sessionQuery, signOut } from "@/lib/session.ts";
import { stored, useStored } from "@/lib/stored.ts";
import { toggleTheme, useTheme } from "@/lib/theme.ts";
import { cn } from "@/lib/utils.ts";
import { BoardBadge, BoardSwitcher } from "./board-switcher.tsx";
import { CommandPalette } from "./command-palette.tsx";
import { NewIssue } from "./new-issue.tsx";
import { runCommand, ShortcutHelp, useShortcuts } from "./shortcuts.tsx";

const sidebar = stored("ashlog-sidebar", ["expanded", "collapsed"] as const);
const lastBoard = stored<string>("ashlog-board");

const LATER = "Coming in a later update";

/** The board the sidebar shows: the one in the address, else the last one visited. */
function useCurrentBoard(boards: Board[]): Board | undefined {
  const { key } = useParams({ strict: false });
  useEffect(() => {
    if (key) lastBoard.set(key);
  }, [key]);
  const remembered = useStored(lastBoard);
  const wanted = key ?? remembered;
  return boards.find((b) => b.key === wanted) ?? (key ? undefined : boards[0]);
}

type NavTo =
  | "/b/$key/list"
  | "/b/$key/board"
  | "/b/$key/epics"
  | "/questions"
  | "/needs-rework"
  | "/roster"
  | "/pull-requests"
  | "/settings";

function NavItem(props: {
  to: NavTo;
  boardKey?: string;
  icon: LucideIcon;
  label: string;
  count?: number | undefined;
  collapsed: boolean;
}) {
  const { icon: Icon, collapsed } = props;
  return (
    <Link
      to={props.to}
      params={props.boardKey ? { key: props.boardKey } : {}}
      title={collapsed ? props.label : undefined}
      aria-label={collapsed ? props.label : undefined}
      className={cn(
        "relative flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground",
        "[&.active]:bg-accent [&.active]:font-medium [&.active]:text-foreground",
        collapsed && "justify-center px-0",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {!collapsed && <span className="flex-1">{props.label}</span>}
      {props.count ? (
        <span
          className={cn(
            "rounded-full bg-secondary px-1.5 text-xs text-secondary-foreground",
            collapsed && "absolute -top-1 -right-1",
          )}
        >
          {props.count}
        </span>
      ) : null}
    </Link>
  );
}

function IconButton(props: {
  label: string;
  icon: LucideIcon;
  onClick?: () => void;
  text?: string | undefined;
}) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.onClick ? props.label : `${props.label}: ${LATER.toLowerCase()}`}
      disabled={!props.onClick}
      onClick={props.onClick}
      className={cn(
        "flex items-center justify-center gap-2 rounded-md p-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 disabled:hover:bg-transparent",
        props.text && "w-full justify-start px-2",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {props.text}
    </button>
  );
}

function SidebarContent(props: { boards: Board[]; collapsed: boolean; onSearch: () => void }) {
  const { boards, collapsed } = props;
  const current = useCurrentBoard(boards);
  const epics = useQuery({ ...epicsQuery(current?.key ?? ""), enabled: !!current && !collapsed });
  const questions = useQuery(openQuestionsQuery);
  const rework = useInfiniteQuery(reworkQuery);
  const working = useQuery(workingAgentsQuery);
  const key = current?.key;
  const section = (title: string) =>
    !collapsed && (
      <h2 className="mt-4 mb-1 px-2 text-xs font-medium text-muted-foreground">{title}</h2>
    );

  return (
    <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
      {collapsed ? (
        <nav aria-label="Boards" className="flex flex-col items-center gap-1 pb-2">
          {boards.map((board) => (
            <Link
              key={board.key}
              to="/b/$key/list"
              params={{ key: board.key }}
              title={board.name}
              aria-label={board.name}
            >
              <BoardBadge board={board} active={board.key === key} />
            </Link>
          ))}
        </nav>
      ) : (
        <BoardSwitcher boards={boards} current={current} />
      )}
      <NewIssue boards={boards} current={current} collapsed={collapsed} />
      <IconButton
        label="Search"
        icon={Search}
        text={collapsed ? undefined : "Search"}
        onClick={props.onSearch}
      />
      {key && (
        <nav aria-label="Board views" className="flex flex-col gap-0.5">
          {section(current.name)}
          <NavItem
            to="/b/$key/list"
            boardKey={key}
            icon={List}
            label="List"
            collapsed={collapsed}
          />
          <NavItem
            to="/b/$key/board"
            boardKey={key}
            icon={Columns3}
            label="Board"
            collapsed={collapsed}
          />
          <NavItem
            to="/b/$key/epics"
            boardKey={key}
            icon={Layers}
            label="Epics"
            collapsed={collapsed}
          />
          {!collapsed &&
            epics.data?.map((epic) => (
              <Link
                key={epic.key}
                to="/b/$key/epics/$epic"
                params={{ key, epic: epic.key }}
                className="ml-6 truncate rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground [&.active]:bg-accent [&.active]:text-foreground"
              >
                {epic.title}
              </Link>
            ))}
        </nav>
      )}
      <nav aria-label="All boards" className="flex flex-col gap-0.5">
        {section("All boards")}
        <NavItem
          to="/questions"
          icon={MessageCircleQuestion}
          label="Questions"
          count={questions.data}
          collapsed={collapsed}
        />
        <NavItem
          to="/needs-rework"
          icon={RotateCcw}
          label="Needs rework"
          count={rework.data?.pages.at(-1)?.total}
          collapsed={collapsed}
        />
        <NavItem
          to="/roster"
          icon={Users}
          label="Roster"
          count={working.data}
          collapsed={collapsed}
        />
        <NavItem
          to="/pull-requests"
          icon={GitPullRequest}
          label="PRs in flight"
          collapsed={collapsed}
        />
        <NavItem to="/settings" icon={Settings} label="Settings" collapsed={collapsed} />
      </nav>
    </div>
  );
}

function SidebarFooter({ collapsed }: { collapsed: boolean }) {
  const session = useQuery(sessionQuery);
  const theme = useTheme();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const out = useMutation({
    mutationFn: signOut,
    onSettled: () => {
      queryClient.clear();
      void navigate({ to: "/sign-in", search: {} });
    },
  });
  const nextTheme = theme === "dark" ? "light" : "dark";
  return (
    <div className={cn("flex items-center gap-1 border-t pt-2", collapsed && "flex-col")}>
      {!collapsed && (
        <button
          type="button"
          onClick={() => out.mutate()}
          title="Sign out"
          className="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
        >
          {session.data?.person}
          {session.data?.readOnly && " (read-only)"}
        </button>
      )}
      <IconButton label="Keyboard shortcuts" icon={CircleHelp} onClick={() => runCommand("help")} />
      <IconButton
        label={`Switch to ${nextTheme} theme`}
        icon={theme === "dark" ? Sun : Moon}
        onClick={toggleTheme}
      />
      <IconButton
        label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        icon={collapsed ? PanelLeftOpen : PanelLeftClose}
        onClick={() => sidebar.set(collapsed ? "expanded" : "collapsed")}
      />
    </div>
  );
}

/** Board name (or "All boards"), then the page, then the epic on an epic page. */
function Breadcrumbs({ boards }: { boards: Board[] }) {
  const matches = useMatches();
  const { key, epic } = useParams({ strict: false });
  const page = matches.findLast((m) => m.staticData.crumb)?.staticData.crumb;
  const trail: ReactNode[] = [
    key ? (boards.find((b) => b.key === key)?.name ?? key) : "All boards",
    page,
    epic,
  ].filter(Boolean);
  return (
    <nav aria-label="Breadcrumb" className="flex h-12 items-center border-b px-6 text-sm">
      <ol className="flex items-center gap-2">
        {trail.map((crumb, i) => (
          <li
            key={String(crumb)}
            className={cn(
              "flex items-center gap-2",
              i === trail.length - 1 ? "font-medium" : "text-muted-foreground",
            )}
          >
            {i > 0 && <span aria-hidden>/</span>}
            {crumb}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The signed-in app: sidebar (or board rail when collapsed), breadcrumbs, page. */
export function AppShell() {
  const boards = useQuery(boardsQuery);
  const collapsed = useStored(sidebar) === "collapsed";
  const list = boards.data ?? [];
  const current = useCurrentBoard(list);
  useLiveUpdates(current?.key);
  const [palette, setPalette] = useState(false);
  useShortcuts({ boards: list, current, sidebar });
  return (
    <div className="flex h-svh">
      <aside
        aria-label="Sidebar"
        data-collapsed={collapsed}
        className={cn(
          "flex shrink-0 flex-col gap-1 border-r bg-card p-2",
          collapsed ? "w-14" : "w-64",
        )}
      >
        <SidebarContent boards={list} collapsed={collapsed} onSearch={() => setPalette(true)} />
        <SidebarFooter collapsed={collapsed} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Breadcrumbs boards={list} />
        <main className="flex-1 overflow-auto p-6">
          <Outlet />
        </main>
      </div>
      <CommandPalette boards={list} current={current} open={palette} onOpenChange={setPalette} />
      <ShortcutHelp />
    </div>
  );
}
