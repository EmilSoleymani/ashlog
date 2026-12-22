import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { GitPullRequest, Plus, X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { TYPES, TypeIcon } from "@/components/issue-badges.tsx";
import { FieldError, useIssueEdit, useSaving } from "@/components/issue-edit.tsx";
import { api, ok } from "@/lib/api.ts";
import type { Issue, IssueDetail } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";
import { buttonClass, inputClass, primaryClass } from "./settings-ui.tsx";

// The issue view's hierarchy and links (#144, docs/ui/issue-list.md decision 5):
// the parent and blocker pickers, removing links, linked pull requests (#202),
// adding a sub-issue in place
// and the comment box. Any issue may be picked; the core refuses what breaks
// ADR 0002 and its message, which names the offending path, shows next to the
// picker.

type SearchPage = InferResponseType<typeof api.search.issues.$get, 200>;
type Found = SearchPage["issues"][number];

/** The search text, settled for a moment so each keystroke is not a request. */
export function useSettled(text: string, ms = 200): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

/**
 * A searchable issue picker: type words or a key, then pick a match. Enter
 * picks the first match; Esc cancels without closing the issue.
 */
export function IssuePicker(props: {
  label: string;
  exclude: string[];
  disabled?: boolean;
  onPick: (key: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const q = useSettled(text.trim());
  const found = useQuery({
    queryKey: ["search", "issues", q],
    queryFn: async () =>
      (await ok<SearchPage>(await api.search.issues.$get({ query: { q, limit: 8 } }))).issues,
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  });
  const matches = (found.data ?? []).filter((i: Found) => !props.exclude.includes(i.key));
  return (
    <div className="flex w-full flex-col gap-1">
      <div className="flex gap-1">
        <input
          aria-label={props.label}
          placeholder="Search by title or key"
          value={text}
          disabled={props.disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              props.onCancel();
            } else if (e.key === "Enter" && matches[0] && q === text.trim()) {
              e.preventDefault();
              props.onPick(matches[0].key);
            }
          }}
          className={cn(inputClass, "min-w-0 flex-1 py-1")}
          // biome-ignore lint/a11y/noAutofocus: the person asked for the picker
          autoFocus
        />
        <button
          type="button"
          onClick={props.onCancel}
          aria-label="Cancel"
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      {q && (
        <ul
          aria-label={`${props.label} matches`}
          className="flex max-h-56 flex-col overflow-y-auto rounded-md border border-border"
        >
          {matches.map((i) => (
            <li key={i.key} className="border-b border-border last:border-b-0">
              <button
                type="button"
                disabled={props.disabled}
                onClick={() => props.onPick(i.key)}
                className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-accent"
              >
                <TypeIcon type={i.type} />
                <span className="font-mono text-xs text-muted-foreground">{i.key}</span>
                <span className="flex-1 truncate">{i.title}</span>
              </button>
            </li>
          ))}
          {found.isSuccess && matches.length === 0 && (
            <li className="px-2 py-1.5 text-sm text-muted-foreground">No matching issues.</li>
          )}
        </ul>
      )}
    </div>
  );
}

/** The parent field: the parent's link, Change and Clear. Epics are always top level. */
export function ParentField(props: { issue: IssueDetail; link: (key: string) => ReactNode }) {
  const { issue } = props;
  const edit = useIssueEdit(issue.key);
  const saving = useSaving(issue.key);
  const [picking, setPicking] = useState(false);
  if (issue.type === "epic") {
    return <span className="text-muted-foreground">Always top level</span>;
  }
  const save = (parent: string | null) =>
    edit.mutate({ parent, if_version: issue.version }, { onSuccess: () => setPicking(false) });
  return (
    <>
      {picking ? (
        <IssuePicker
          label="Parent"
          exclude={[issue.key, ...(issue.parentKey ? [issue.parentKey] : [])]}
          disabled={saving}
          onPick={save}
          onCancel={() => {
            edit.reset();
            setPicking(false);
          }}
        />
      ) : (
        <>
          {issue.parentKey ? (
            props.link(issue.parentKey)
          ) : (
            <span className="text-muted-foreground">None</span>
          )}
          <button
            type="button"
            onClick={() => {
              edit.reset();
              setPicking(true);
            }}
            className="rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {issue.parentKey ? "Change" : "Set parent"}
          </button>
          {issue.parentKey && (
            <button
              type="button"
              disabled={saving}
              onClick={() => save(null)}
              className="rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Clear
            </button>
          )}
        </>
      )}
      <FieldError error={edit.error} />
    </>
  );
}

/** A links change, then every query refetches so the list's Blocked tag follows. */
function useLinkChange<T>(fn: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => queryClient.invalidateQueries() });
}

/** Adds a blocker through the picker; a refusal names the cycle next to it. */
export function AddBlocker({ issue }: { issue: IssueDetail }) {
  const [picking, setPicking] = useState(false);
  const add = useLinkChange(async (blocker: string) =>
    ok<Issue>(
      await api.issues[":ref"]["blocked-by"].$post({
        param: { ref: issue.key },
        json: { blocker },
      }),
    ),
  );
  return (
    <div className="flex flex-col gap-1">
      {picking ? (
        <IssuePicker
          label="Blocked by"
          exclude={[issue.key, ...issue.blockedBy.map((i) => i.key)]}
          disabled={add.isPending}
          onPick={(key) => add.mutate(key, { onSuccess: () => setPicking(false) })}
          onCancel={() => {
            add.reset();
            setPicking(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            add.reset();
            setPicking(true);
          }}
          className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3" aria-hidden />
          Add blocker
        </button>
      )}
      <FieldError error={add.error} />
    </div>
  );
}

/** Removes one blocked-by link: `issue` stops being blocked by `blocker`. */
export function RemoveLink(props: { issue: string; blocker: string; label: string }) {
  const remove = useLinkChange(async () =>
    ok<Issue>(
      await api.issues[":ref"]["blocked-by"][":blocker"].$delete({
        param: { ref: props.issue, blocker: props.blocker },
      }),
    ),
  );
  return (
    <>
      <button
        type="button"
        aria-label={props.label}
        title={props.label}
        disabled={remove.isPending}
        onClick={() => remove.mutate(undefined)}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="size-3.5" aria-hidden />
      </button>
      {remove.error && <FieldError error={remove.error} />}
    </>
  );
}

/** The owner, name and number in a pull request's URL. */
function pullRequestParts(url: string) {
  const [owner = "", name = "", , number = ""] = new URL(url).pathname.split("/").slice(1);
  return { owner, name, number };
}

function UnlinkPullRequest(props: { issueKey: string; url: string; label: string }) {
  const unlink = useLinkChange(async () =>
    ok<Issue>(
      await api.issues[":ref"]["pull-requests"][":owner"][":name"][":number"].$delete({
        param: { ref: props.issueKey, ...pullRequestParts(props.url) },
      }),
    ),
  );
  return (
    <>
      <button
        type="button"
        aria-label={props.label}
        title={props.label}
        disabled={unlink.isPending}
        onClick={() => unlink.mutate(undefined)}
        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="size-3.5" aria-hidden />
      </button>
      {unlink.error && <FieldError error={unlink.error} />}
    </>
  );
}

/** The issue's linked pull requests, each with Unlink, and a form to link one by its URL. */
export function PullRequests({ issue }: { issue: IssueDetail }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const link = useLinkChange(async () =>
    ok<Issue>(
      await api.issues[":ref"]["pull-requests"].$post({
        param: { ref: issue.key },
        json: { url: url.trim() },
      }),
    ),
  );
  const close = () => {
    link.reset();
    setUrl("");
    setOpen(false);
  };
  return (
    <>
      {issue.pullRequests.length > 0 && (
        <ul className="flex flex-col rounded-md border border-border">
          {issue.pullRequests.map((pull) => {
            const { owner, name, number } = pullRequestParts(pull);
            const label = `${owner}/${name}#${number}`;
            return (
              <li
                key={pull}
                className="flex items-center gap-2 border-b border-border px-2 py-1.5 text-sm last:border-b-0"
              >
                <GitPullRequest className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <a
                  href={pull}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate hover:underline"
                >
                  {label}
                </a>
                <UnlinkPullRequest issueKey={issue.key} url={pull} label={`Unlink ${label}`} />
              </li>
            );
          })}
        </ul>
      )}
      {open ? (
        <form
          aria-label="Link pull request"
          onSubmit={(e) => {
            e.preventDefault();
            link.mutate(undefined, { onSuccess: close });
          }}
          className="flex flex-wrap gap-1"
        >
          <input
            aria-label="Pull request URL"
            placeholder="https://github.com/owner/repo/pull/12"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close();
              }
            }}
            className={cn(inputClass, "min-w-0 flex-1 py-1")}
            // biome-ignore lint/a11y/noAutofocus: the person asked to link one
            autoFocus
          />
          <button type="submit" disabled={link.isPending || !url.trim()} className={primaryClass}>
            Link
          </button>
          <button type="button" onClick={close} className={buttonClass}>
            Cancel
          </button>
          <FieldError error={link.error} />
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3" aria-hidden />
          Link pull request
        </button>
      )}
    </>
  );
}

/**
 * Creates a child of this issue in place: ticket type and title. Like the New
 * issue dialog, it sends no column: the core starts it in the board's first
 * Backlog column, else its first Todo column.
 */
export function AddSubIssue({ issue }: { issue: IssueDetail }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<Issue["type"]>("task");
  const [title, setTitle] = useState("");
  const create = useLinkChange(async () =>
    ok<Issue>(
      await api.boards[":key"].issues.$post({
        param: { key: issue.boardKey },
        json: { type, title, parent: issue.key },
      }),
    ),
  );
  const noun = issue.type === "epic" ? "child issue" : "sub-issue";
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <Plus className="size-3" aria-hidden />
        Add {noun}
      </button>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(undefined, { onSuccess: () => setTitle("") });
  };
  return (
    <form onSubmit={submit} aria-label={`Add ${noun}`} className="flex flex-wrap gap-1">
      <select
        aria-label={`New ${noun} type`}
        value={type}
        onChange={(e) => setType(e.target.value as Issue["type"])}
        className={cn(inputClass, "py-1")}
      >
        {Object.entries(TYPES)
          .filter(([value]) => value !== "epic")
          .map(([value, t]) => (
            <option key={value} value={value}>
              {t.label}
            </option>
          ))}
      </select>
      <input
        aria-label={`New ${noun} title`}
        placeholder="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            create.reset();
            setOpen(false);
          }
        }}
        className={cn(inputClass, "min-w-0 flex-1 py-1")}
        // biome-ignore lint/a11y/noAutofocus: the person asked to add one
        autoFocus
      />
      <button type="submit" disabled={create.isPending || !title.trim()} className={primaryClass}>
        Add
      </button>
      <button type="button" onClick={() => setOpen(false)} className={buttonClass}>
        Cancel
      </button>
      <FieldError error={create.error} />
    </form>
  );
}

/** The comment box: Markdown, posted to the issue's activity stream. */
export function CommentBox({ issueKey }: { issueKey: string }) {
  const [body, setBody] = useState("");
  const post = useLinkChange(async () =>
    ok(await api.issues[":ref"].comments.$post({ param: { ref: issueKey }, json: { body } })),
  );
  const submit = () => post.mutate(undefined, { onSuccess: () => setBody("") });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex flex-col gap-1.5"
    >
      <textarea
        aria-label="Add a comment"
        placeholder="Add a comment (Markdown)"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (body.trim()) submit();
          }
        }}
        rows={3}
        className={cn(inputClass, "w-full")}
      />
      <div className="flex items-center gap-2">
        <button type="submit" disabled={post.isPending || !body.trim()} className={primaryClass}>
          Comment
        </button>
        <span className="text-xs text-muted-foreground">Markdown. Ctrl+Enter posts.</span>
      </div>
      <FieldError error={post.error} />
    </form>
  );
}
