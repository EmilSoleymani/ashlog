import { queryOptions, useQuery } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { type FormEvent, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import type { Board } from "@/lib/queries.ts";
import { connectionsQuery } from "./github-connections.tsx";
import {
  buttonClass,
  InlineError,
  inputClass,
  primaryClass,
  Section,
  useSettingsWrite,
} from "./settings-ui.tsx";

type WatchedRepo = InferResponseType<
  (typeof api.boards)[":key"]["repos"]["$get"],
  200
>["repos"][number];

export const watchedReposQuery = (key: string) =>
  queryOptions({
    queryKey: ["boards", key, "repos"],
    queryFn: async () =>
      (await ok<{ repos: WatchedRepo[] }>(await api.boards[":key"].repos.$get({ param: { key } })))
        .repos,
  });

type Update = { default?: true; reportCi?: boolean; ciIgnore?: string[] };

const paramOf = (board: Board, repo: WatchedRepo) => {
  const [owner = "", name = ""] = repo.repo.split("/");
  return { key: board.key, owner, name };
};

function useUpdateRepo(board: Board, repo: WatchedRepo) {
  const param = paramOf(board, repo);
  return useSettingsWrite(async (json: Update) =>
    ok<WatchedRepo>(await api.boards[":key"].repos[":owner"][":name"].$patch({ param, json })),
  );
}

/**
 * CI reporting (ADR 0016): the toggle, the fine-grained token warning and the
 * ignore list of check-name globs. The core refuses a second board per repo.
 */
function CiReporting({ board, repo }: { board: Board; repo: WatchedRepo }) {
  const toggle = useUpdateRepo(board, repo);
  const save = useUpdateRepo(board, repo);
  const [ignore, setIgnore] = useState(repo.ciIgnore.join(", "));
  // Shown at once and put back when the core refuses (another board reports it).
  const [on, setOn] = useState(repo.reportCi);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const ciIgnore = ignore
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    save.mutate({ ciIgnore });
  };
  return (
    <div className="flex w-full flex-col gap-2 pl-1">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="accent-primary"
          checked={on}
          disabled={toggle.isPending}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next);
            toggle.mutate({ reportCi: next }, { onError: () => setOn(!next) });
          }}
        />
        Report CI failures
      </label>
      {repo.ciWarning && (
        <p role="note" className="text-xs text-amber-700 dark:text-amber-400">
          {repo.ciWarning}
        </p>
      )}
      <InlineError error={toggle.error} />
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <label className="flex flex-1 items-center gap-2 text-sm">
          Ignored checks
          <input
            value={ignore}
            onChange={(e) => setIgnore(e.target.value)}
            placeholder="codecov/*, lint"
            className={`${inputClass} min-w-48 flex-1 font-mono`}
          />
        </label>
        <button type="submit" disabled={save.isPending} className={buttonClass}>
          Save ignored checks
        </button>
      </form>
      <InlineError error={save.error} />
    </div>
  );
}

function RepoRow({ board, repo }: { board: Board; repo: WatchedRepo }) {
  const param = paramOf(board, repo);
  const makeDefault = useUpdateRepo(board, repo);
  const unwatch = useSettingsWrite(async () => {
    const res = await api.boards[":key"].repos[":owner"][":name"].$delete({ param });
    if (!res.ok) await ok(res);
  });
  return (
    <li aria-label={repo.repo} className="flex flex-wrap items-center gap-2 py-2">
      <span className="font-mono text-sm">{repo.repo}</span>
      {repo.isDefault ? (
        <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
          Default
        </span>
      ) : (
        <button
          type="button"
          disabled={makeDefault.isPending}
          onClick={() => makeDefault.mutate({ default: true })}
          className={buttonClass}
        >
          Make default
        </button>
      )}
      <button
        type="button"
        disabled={unwatch.isPending}
        onClick={() => unwatch.mutate()}
        className={`${buttonClass} ml-auto`}
      >
        Unwatch
      </button>
      <InlineError error={makeDefault.error ?? unwatch.error} />
      <CiReporting board={board} repo={repo} />
    </li>
  );
}

/**
 * The repos a board watches and its default repo (ADR 0006). Only repos one of
 * the install's GitHub connections reaches can be picked.
 */
export function WatchedRepos({ board }: { board: Board }) {
  const watched = useQuery(watchedReposQuery(board.key));
  const connections = useQuery(connectionsQuery);
  const [pick, setPick] = useState("");
  const list = watched.data ?? [];
  const taken = new Set(list.map((r) => r.repo.toLowerCase()));
  const reachable = [...new Set((connections.data ?? []).flatMap((c) => c.repos))].sort((a, b) =>
    a.localeCompare(b),
  );
  const choices = reachable.filter((r) => !taken.has(r.toLowerCase()));
  const watch = useSettingsWrite(async (repo: string) =>
    ok<WatchedRepo>(
      await api.boards[":key"].repos.$post({ param: { key: board.key }, json: { repo } }),
    ),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const repo = pick || choices[0];
    if (repo) watch.mutate(repo, { onSuccess: () => setPick("") });
  };

  return (
    <Section title="Watched repos">
      <p className="text-sm text-muted-foreground">
        The GitHub repos this board follows. Issues with no repos of their own work in the default
        repo. Unwatching keeps links and the last pull request state. With Report CI failures on,
        failing checks on the default branch and tags become CI failure issues here; only one board
        may report each repo.
      </p>
      <InlineError error={watched.error} />
      {watched.isSuccess && list.length === 0 && (
        <p className="text-sm text-muted-foreground">This board watches no repos yet.</p>
      )}
      {list.length > 0 && (
        <ul aria-label="Watched repos" className="divide-y">
          {list.map((r) => (
            <RepoRow
              key={`${r.repo}-${r.isDefault}-${r.ciIgnore.join(",")}`}
              board={board}
              repo={r}
            />
          ))}
        </ul>
      )}
      {connections.isSuccess && reachable.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Add a GitHub connection below to pick repos to watch.
        </p>
      ) : (
        choices.length > 0 && (
          <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-sm">
              Repo to watch
              <select
                value={pick || choices[0]}
                onChange={(e) => setPick(e.target.value)}
                className={inputClass}
              >
                {choices.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={watch.isPending} className={primaryClass}>
              Watch repo
            </button>
          </form>
        )
      )}
      <InlineError error={watch.error} />
    </Section>
  );
}
