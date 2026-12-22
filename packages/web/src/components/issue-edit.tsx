import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType } from "hono/client";
import { Archive, ArchiveRestore, MoreHorizontal, Pencil, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { MarkdownText } from "@/components/issue-view.tsx";
import { ApiError, api, ok } from "@/lib/api.ts";
import {
  boardsQuery,
  type Issue,
  type IssueDetail,
  issueQuery,
  labelsQuery,
} from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";
import { buttonClass, inputClass, primaryClass } from "./settings-ui.tsx";
import { watchedReposQuery } from "./watched-repos.tsx";

// Editing the issue view (#143, docs/ui/issue-list.md decisions 3-4 and 6).
// Every save is one PATCH /issues/{ref} with if_version, so an edit made
// against an older version is refused (409) instead of overwriting.

type EditBody = InferRequestType<(typeof api.issues)[":ref"]["$patch"]>["json"];

/** True for the refusal that means "it changed since you read it". */
const isConflict = (err: unknown): err is ApiError =>
  err instanceof ApiError && err.code === "conflict";

/** The newer issue a conflict carried, when it carried one. */
const newer = (err: unknown) => (isConflict(err) ? (err.current as Issue | undefined) : undefined);

const editKey = (ref: string) => ["issue-edit", ref];

/**
 * One save of an issue. The answer (or, on a conflict, the newer issue) goes
 * straight into the view, so the next save sends the new version; then every
 * query refetches, so the list follows.
 */
export function useIssueEdit(ref: string) {
  const queryClient = useQueryClient();
  const show = (issue: Issue | undefined) =>
    issue &&
    queryClient.setQueryData(issueQuery(ref).queryKey, (old) => old && { ...old, ...issue });
  return useMutation({
    mutationKey: editKey(ref),
    mutationFn: async (json: EditBody) =>
      ok<Issue>(await api.issues[":ref"].$patch({ param: { ref }, json })),
    onSuccess: show,
    onError: (err) => show(newer(err)),
    onSettled: () => queryClient.invalidateQueries(),
  });
}

/** True while any save of this issue is on its way: the fields wait, so each save sends the latest version. */
export const useSaving = (ref: string) => useIsMutating({ mutationKey: editKey(ref) }) > 0;

/** A server refusal, next to the field that caused it. */
export function FieldError({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="w-full text-xs text-destructive">
      {isConflict(error)
        ? "Someone changed this issue since you opened it, so nothing was saved. The newer version is shown."
        : error.message}
    </p>
  );
}

type Option = { value: string; label: string };

/** A field that saves the moment a new option is picked. */
export function SelectField(props: {
  issue: IssueDetail;
  label: string;
  value: string;
  options: Option[];
  toBody: (value: string) => EditBody;
  children?: ReactNode;
}) {
  const edit = useIssueEdit(props.issue.key);
  const saving = useSaving(props.issue.key);
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <>
      {props.children}
      <select
        aria-label={props.label}
        aria-invalid={edit.isError}
        value={picked ?? props.value}
        disabled={saving}
        onChange={(e) => {
          setPicked(e.target.value);
          edit.mutate(
            { ...props.toBody(e.target.value), if_version: props.issue.version },
            { onSettled: () => setPicked(null) },
          );
        }}
        className={cn(inputClass, "max-w-full min-w-0 py-1")}
      >
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <FieldError error={edit.error} />
    </>
  );
}

/** The issue's status: any column of its board. */
export function StatusField({ issue }: { issue: IssueDetail }) {
  const board = useQuery(boardsQuery).data?.find((b) => b.key === issue.boardKey);
  const columns = board?.columns ?? [{ id: issue.columnId, name: issue.status }];
  return (
    <SelectField
      issue={issue}
      label="Status"
      value={String(issue.columnId)}
      options={columns.map((c) => ({ value: String(c.id), label: c.name }))}
      toBody={(v) => ({ columnId: Number(v) })}
    />
  );
}

/** The issue's labels: remove one with its ×, add one of the board's from the picker. */
export function LabelsField({ issue }: { issue: IssueDetail }) {
  const edit = useIssueEdit(issue.key);
  const saving = useSaving(issue.key);
  const labels = useQuery(labelsQuery(issue.boardKey)).data ?? [];
  const addable = labels.filter((l) => l.archivedAt === null && !issue.labels.includes(l.name));
  const save = (body: EditBody) => edit.mutate({ ...body, if_version: issue.version });
  return (
    <>
      {issue.labels.map((l) => (
        <span
          key={l}
          className="flex items-center gap-0.5 rounded bg-secondary py-0.5 pr-0.5 pl-1.5 text-xs"
        >
          {l}
          <button
            type="button"
            aria-label={`Remove label ${l}`}
            disabled={saving}
            onClick={() => save({ removeLabels: [l] })}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      {addable.length > 0 && (
        <select
          aria-label="Add label"
          value=""
          disabled={saving}
          onChange={(e) => save({ addLabels: [e.target.value] })}
          className={cn(inputClass, "py-0.5 text-xs")}
        >
          <option value="">Add label…</option>
          {addable.map((l) => (
            <option key={l.id} value={l.name}>
              {l.name}
            </option>
          ))}
        </select>
      )}
      {issue.labels.length === 0 && addable.length === 0 && (
        <span className="text-muted-foreground">None</span>
      )}
      <FieldError error={edit.error} />
    </>
  );
}

const REPOS_SOURCE: Record<IssueDetail["reposSource"], string> = {
  set: "",
  inherited: "inherited from parent",
  board_default: "board default",
  none: "",
};

/**
 * The issue's repos (CONTEXT.md: Repos). Its own list can be edited; an
 * inherited or default list is shown as such, and adding a repo to it makes
 * the issue's own list from it. A repo the board stopped watching is marked.
 */
export function ReposField({ issue }: { issue: IssueDetail }) {
  const edit = useIssueEdit(issue.key);
  const saving = useSaving(issue.key);
  const watched = useQuery(watchedReposQuery(issue.boardKey)).data ?? [];
  const own = issue.reposSource === "set";
  const current = issue.repos.map((r) => r.repo);
  const addable = watched.filter((w) => !current.includes(w.repo));
  const save = (repos: string[]) => edit.mutate({ repos, if_version: issue.version });
  // Adding to an inherited list keeps the watched ones it showed.
  const base = own ? current : issue.repos.filter((r) => r.watched).map((r) => r.repo);
  return (
    <fieldset
      aria-label="Repos"
      className="m-0 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0"
    >
      {issue.repos.map((r) => (
        <span
          key={r.repo}
          className="flex items-center gap-0.5 rounded bg-secondary py-0.5 pr-0.5 pl-1.5 font-mono text-xs"
        >
          {r.repo}
          {!r.watched && (
            <span className="ml-1 font-sans text-amber-700 dark:text-amber-300">unwatched</span>
          )}
          {own && (
            <button
              type="button"
              aria-label={`Remove repo ${r.repo}`}
              disabled={saving}
              onClick={() => save(current.filter((c) => c !== r.repo))}
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" aria-hidden />
            </button>
          )}
        </span>
      ))}
      {REPOS_SOURCE[issue.reposSource] && (
        <span className="text-xs text-muted-foreground">({REPOS_SOURCE[issue.reposSource]})</span>
      )}
      {addable.length > 0 && (
        <select
          aria-label="Add repo"
          value=""
          disabled={saving}
          onChange={(e) => save([...base, e.target.value])}
          className={cn(inputClass, "py-0.5 text-xs")}
        >
          <option value="">Add repo…</option>
          {addable.map((w) => (
            <option key={w.repo} value={w.repo}>
              {w.repo}
            </option>
          ))}
        </select>
      )}
      {own && (
        <button
          type="button"
          disabled={saving}
          aria-label="Inherit repos"
          title="Clear this issue's own repos so it inherits again"
          onClick={() => save([])}
          className="rounded px-1 text-xs text-muted-foreground underline hover:text-foreground"
        >
          Inherit
        </button>
      )}
      {issue.repos.length === 0 && addable.length === 0 && (
        <span className="text-muted-foreground">None (the board watches no repos)</span>
      )}
      <FieldError error={edit.error} />
    </fieldset>
  );
}

/**
 * A text the person edits and then saves: the draft and the version it started
 * from live here, so a conflict keeps the draft and shows the newer text.
 * Saving again applies the draft over the newer version.
 */
function useTextEdit(issue: IssueDetail, field: "title" | "description") {
  const edit = useIssueEdit(issue.key);
  const [draft, setDraft] = useState<string | null>(null);
  const [base, setBase] = useState(issue.version);
  const conflict = newer(edit.error);
  return {
    edit,
    draft,
    setDraft,
    conflict,
    start: () => {
      edit.reset();
      setBase(issue.version);
      setDraft(issue[field]);
    },
    cancel: () => {
      edit.reset();
      setDraft(null);
    },
    save: () =>
      edit.mutate({ [field]: draft ?? "", if_version: base } as EditBody, {
        onSuccess: () => setDraft(null),
        onError: (err) => {
          const current = newer(err);
          if (current) setBase(current.version);
        },
      }),
    /** Esc cancels the edit instead of closing the issue; Ctrl/Cmd+Enter saves. */
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        edit.reset();
        setDraft(null);
      }
    },
  };
}

function SaveButtons(props: { pending: boolean; onCancel: () => void; again: boolean }) {
  return (
    <div className="flex gap-2">
      <button type="submit" disabled={props.pending} className={primaryClass}>
        {props.again ? "Save over the newer version" : "Save"}
      </button>
      <button type="button" onClick={props.onCancel} className={buttonClass}>
        Cancel
      </button>
    </div>
  );
}

/** The title: a heading that turns into a field on click. */
export function TitleEditor({ issue, icon }: { issue: IssueDetail; icon: ReactNode }) {
  const text = useTextEdit(issue, "title");
  if (text.draft === null) {
    return (
      <h2 className="flex items-start gap-2 text-lg font-semibold">
        {icon}
        <button
          type="button"
          title="Edit title"
          onClick={text.start}
          className="rounded px-1 text-left hover:bg-accent"
        >
          {issue.title}
        </button>
      </h2>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        text.save();
      }}
      className="flex flex-col gap-2"
    >
      <input
        aria-label="Title"
        aria-invalid={text.edit.isError}
        value={text.draft}
        onChange={(e) => text.setDraft(e.target.value)}
        onKeyDown={text.onKeyDown}
        className={cn(inputClass, "text-lg font-semibold")}
        // biome-ignore lint/a11y/noAutofocus: the person clicked the title to edit it
        autoFocus
      />
      {text.conflict && (
        <p className="text-xs text-muted-foreground">Newer title: {text.conflict.title}</p>
      )}
      <FieldError error={text.edit.error} />
      <SaveButtons pending={text.edit.isPending} onCancel={text.cancel} again={!!text.conflict} />
    </form>
  );
}

/** The description: rendered Markdown that turns into an editor on click (decision 6). */
export function DescriptionEditor({ issue }: { issue: IssueDetail }) {
  const text = useTextEdit(issue, "description");
  if (text.draft === null) {
    const empty = !issue.description.trim();
    return (
      <div className="group relative">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a click on the text edits it, as in Jira; the Edit button is the keyboard path */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the Edit button is the keyboard path */}
        <div
          onClick={(e) => !(e.target as Element).closest("a") && text.start()}
          className="cursor-text rounded-md p-1 hover:bg-accent/50"
        >
          {empty ? (
            <p className="text-sm text-muted-foreground">No description.</p>
          ) : (
            <MarkdownText text={issue.description} />
          )}
        </div>
        <button
          type="button"
          onClick={text.start}
          className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <Pencil className="size-3" aria-hidden />
          {empty ? "Add a description" : "Edit description"}
        </button>
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        text.save();
      }}
      className="flex flex-col gap-2"
    >
      {text.conflict && (
        <section
          aria-label="Newer description"
          className="rounded-md border border-amber-500/50 p-2"
        >
          <p className="mb-1 text-xs font-medium">The newer description:</p>
          <MarkdownText text={text.conflict.description || "(empty)"} />
        </section>
      )}
      <textarea
        aria-label="Description"
        aria-invalid={text.edit.isError}
        value={text.draft}
        onChange={(e) => text.setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            text.save();
          } else text.onKeyDown(e);
        }}
        rows={10}
        className={cn(inputClass, "font-mono")}
        // biome-ignore lint/a11y/noAutofocus: the person clicked the description to edit it
        autoFocus
      />
      <p className="text-xs text-muted-foreground">Markdown. Ctrl+Enter saves, Esc cancels.</p>
      <FieldError error={text.edit.error} />
      <SaveButtons pending={text.edit.isPending} onCancel={text.cancel} again={!!text.conflict} />
    </form>
  );
}

/** The view's menu: archive the issue, or restore it once archived. */
export function IssueMenu({ issue }: { issue: IssueDetail }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const archived = issue.archivedAt !== null;
  const act = useMutation({
    mutationFn: async () => {
      const route = api.issues[":ref"][archived ? "restore" : "archive"];
      return ok<Issue>(await route.$post({ param: { ref: issue.key } }));
    },
    onSettled: () => queryClient.invalidateQueries(),
  });
  const Icon = archived ? ArchiveRestore : Archive;
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Issue actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Issue actions"
          className="absolute right-0 z-10 mt-1 w-40 rounded-md border border-border bg-background p-1 shadow-md"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => act.mutate(undefined, { onSettled: () => setOpen(false) })}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
          >
            <Icon className="size-4" aria-hidden />
            {archived ? "Restore" : "Archive"}
          </button>
        </div>
      )}
      {act.error && (
        <div className="absolute right-0 mt-1 w-64 rounded-md border bg-background p-2 shadow-md">
          <FieldError error={act.error} />
        </div>
      )}
    </div>
  );
}
