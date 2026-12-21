import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiTokens } from "@/components/api-tokens.tsx";
import { BoardDetails, ColumnSettings, NewBoardForm } from "@/components/board-settings.tsx";
import { ChannelSettings } from "@/components/channel-settings.tsx";
import { GitHubConnections } from "@/components/github-connections.tsx";
import { LabelSettings } from "@/components/label-settings.tsx";
import { inputClass } from "@/components/settings-ui.tsx";
import { WatchedRepos } from "@/components/watched-repos.tsx";
import { boardsQuery } from "@/lib/queries.ts";

/**
 * Settings for the whole install. `board` picks the board whose name, columns
 * and labels are shown (else the last board visited); `new` focuses New board,
 * as the board switcher's New board does. Notification channels and watched repos follow them, then GitHub
 * connections and API tokens.
 */
export function Settings(props: { board: string | undefined; focusNew: boolean }) {
  const { board: wanted, focusNew } = props;
  const boards = useQuery(boardsQuery).data ?? [];
  const navigate = useNavigate();
  const last = globalThis.localStorage?.getItem("ashlog-board");
  const board =
    boards.find((b) => b.key === wanted) ?? boards.find((b) => b.key === last) ?? boards[0];
  const pick = (key: string | undefined) =>
    navigate({ to: "/settings", search: key ? { board: key } : {} });

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <h1 className="text-xl font-semibold">Settings</h1>
      <NewBoardForm focus={focusNew} />
      {board && (
        <>
          <label className="flex items-center gap-2 text-sm font-medium">
            Board settings for
            <select value={board.key} onChange={(e) => pick(e.target.value)} className={inputClass}>
              {boards.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.key} · {b.name}
                </option>
              ))}
            </select>
          </label>
          {/* Keyed by board so drafts reset when another board is picked. */}
          <div key={board.key} className="flex flex-col gap-6">
            <BoardDetails
              key={board.name}
              board={board}
              onArchived={() => pick(boards.find((b) => b.key !== board.key)?.key)}
            />
            <ColumnSettings board={board} />
            <LabelSettings board={board} />
            <ChannelSettings board={board} />
            <WatchedRepos board={board} />
          </div>
        </>
      )}
      <GitHubConnections />
      <ApiTokens />
    </div>
  );
}
