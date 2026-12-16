import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SquarePen, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, ok } from "@/lib/api.ts";
import { TICKET_TYPES } from "@/lib/list-search.ts";
import type { Board, Issue, TicketType } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";

type Field = "board" | "type" | "title";

/** Which field a server error is about: "Invalid request at title: ..." names it. */
function fieldOf(err: ApiError): Field | undefined {
  const at = /^Invalid request at (\w+)/.exec(err.message)?.[1];
  if (at === "title" || at === "type") return at;
  if (at === "columnId" || err.code === "not_found") return "board";
  return undefined;
}

/**
 * A person's new issue starts in the board's first Backlog column (docs/ui/app-shell.md
 * decision 4); a board without one gets the core default, its first Todo column.
 * Tech debt #169: this placement rule belongs in the core.
 */
export function backlogColumn(board: Board): number | undefined {
  return [...board.columns]
    .sort((a, b) => a.position - b.position)
    .find((c) => c.category === "backlog")?.id;
}

const inputClass =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive";

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  );
}

/** The create dialog: board, ticket type and title. Esc or Cancel closes it without creating. */
function NewIssueDialog(props: {
  boards: Board[];
  defaultBoard: string | undefined;
  onClose: () => void;
  onCreated: (issue: Issue) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [boardKey, setBoardKey] = useState(props.defaultBoard ?? props.boards[0]?.key ?? "");
  const [type, setType] = useState<TicketType>("task");
  const [title, setTitle] = useState("");
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: async () => {
      const board = props.boards.find((b) => b.key === boardKey);
      const columnId = board && backlogColumn(board);
      return ok<Issue>(
        await api.boards[":key"].issues.$post({
          param: { key: boardKey },
          json: { type, title, ...(columnId === undefined ? {} : { columnId }) },
        }),
      );
    },
    onSuccess: (issue) => {
      void queryClient.invalidateQueries();
      props.onCreated(issue);
    },
  });

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const err = create.error instanceof ApiError ? create.error : undefined;
  const errorFor = (field: Field) => (err && fieldOf(err) === field ? err.message : undefined);
  const general = create.error && (!err || !fieldOf(err)) ? create.error.message : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    // The native dialog traps focus and closes on Esc, firing "close".
    <dialog
      ref={ref}
      aria-labelledby="new-issue-title"
      onClose={props.onClose}
      className="m-auto w-full max-w-md rounded-lg border bg-popover p-0 text-popover-foreground shadow-lg backdrop:bg-black/40"
    >
      <form onSubmit={submit} className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between">
          <h2 id="new-issue-title" className="text-base font-semibold">
            New issue
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={() => ref.current?.close()}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Board
            <select
              value={boardKey}
              onChange={(e) => setBoardKey(e.target.value)}
              aria-invalid={!!errorFor("board")}
              aria-describedby="new-issue-board-error"
              className={inputClass}
            >
              {props.boards.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.key} · {b.name}
                </option>
              ))}
            </select>
            <FieldError id="new-issue-board-error" message={errorFor("board")} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Ticket type
            <select
              value={type}
              onChange={(e) => setType(e.target.value as TicketType)}
              aria-invalid={!!errorFor("type")}
              aria-describedby="new-issue-type-error"
              className={inputClass}
            >
              {TICKET_TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <FieldError id="new-issue-type-error" message={errorFor("type")} />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Title
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            aria-invalid={!!errorFor("title")}
            aria-describedby="new-issue-title-error"
            className={inputClass}
          />
          <FieldError id="new-issue-title-error" message={errorFor("title")} />
        </label>
        <p className="text-xs text-muted-foreground">Starts in Backlog at Needs triage.</p>
        {general && (
          <p role="alert" className="text-sm text-destructive">
            {general}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="rounded-md px-3 py-2 text-sm hover:bg-accent"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={create.isPending || !boardKey}
            className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            Create issue
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A short notice in the corner linking to the new issue's board; it fades after a while. */
function CreatedToast({ issue, onDismiss }: { issue: Issue; onDismiss: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, 8000);
    return () => clearTimeout(timer);
  }, [onDismiss]);
  return (
    <div
      role="status"
      className="fixed right-4 bottom-4 z-30 flex items-center gap-3 rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg"
    >
      <span>
        Created{" "}
        <Link
          to="/b/$key/list"
          params={{ key: issue.boardKey }}
          onClick={onDismiss}
          className="font-medium underline underline-offset-4"
        >
          {issue.key}
        </Link>{" "}
        <span className="text-muted-foreground">{issue.title}</span>
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="rounded-md p-1 text-muted-foreground hover:bg-accent"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

const newIssueOpeners = new Set<() => void>();

/** Opens the New issue dialog from elsewhere, such as the command palette. */
export function openNewIssue() {
  for (const open of newIssueOpeners) open();
}

/** The sidebar's New issue button, its dialog and the toast after a create. */
export function NewIssue(props: {
  boards: Board[];
  current: Board | undefined;
  collapsed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<Issue>();
  const dismiss = useCallback(() => setCreated(undefined), []);
  const hasBoards = props.boards.length > 0;
  useEffect(() => {
    if (!hasBoards) return;
    const open = () => setOpen(true);
    newIssueOpeners.add(open);
    return () => {
      newIssueOpeners.delete(open);
    };
  }, [hasBoards]);
  return (
    <>
      <button
        type="button"
        aria-label="New issue"
        title="New issue"
        disabled={props.boards.length === 0}
        onClick={() => setOpen(true)}
        className={cn(
          "flex items-center justify-center gap-2 rounded-md p-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 disabled:hover:bg-transparent",
          !props.collapsed && "w-full justify-start px-2",
        )}
      >
        <SquarePen className="size-4 shrink-0" aria-hidden />
        {!props.collapsed && "New issue"}
      </button>
      {open && (
        <NewIssueDialog
          boards={props.boards}
          defaultBoard={props.current?.key}
          onClose={() => setOpen(false)}
          onCreated={(issue) => {
            setOpen(false);
            setCreated(issue);
          }}
        />
      )}
      {created && <CreatedToast issue={created} onDismiss={dismiss} />}
    </>
  );
}
