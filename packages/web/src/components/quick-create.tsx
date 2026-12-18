import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import { TICKET_TYPES } from "@/lib/list-search.ts";
import type { Board, Issue, RowFilters, TicketType } from "@/lib/queries.ts";

/**
 * Where a quick-created issue lands: the status and epic of the active filters
 * when exactly one of each is picked. With no single status it sends no column,
 * and the core puts the issue in the board's first Backlog column (or Todo).
 */
export function quickCreateTarget(board: Board | undefined, filters: RowFilters) {
  const [status] = filters.status.length === 1 ? filters.status : [];
  const column = status === undefined ? undefined : board?.columns.find((c) => c.id === status);
  const [epic] = filters.epic.length === 1 ? filters.epic : [];
  return { columnId: column?.id, columnName: column?.name, epic };
}

/** The hint when no single status is filtered: the core's default placement. */
export const DEFAULT_PLACE = "In Backlog (Todo if the board has none)";

/**
 * The create row at the top of the List view (docs/ui/issue-list.md decision 2):
 * pick a ticket type, type a title, press Enter.
 */
export function QuickCreate(props: {
  boardKey: string;
  board: Board | undefined;
  filters: RowFilters;
  onCreated: (issue: Issue) => void;
}) {
  const { boardKey, board, filters } = props;
  // A single type filter is the likely type, so the new issue stays in view.
  const [type, setType] = useState<TicketType>(
    filters.type.length === 1 && filters.type[0] ? filters.type[0] : "task",
  );
  const [title, setTitle] = useState("");
  const target = quickCreateTarget(board, filters);
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: async () =>
      ok<Issue>(
        await api.boards[":key"].issues.$post({
          param: { key: boardKey },
          json: {
            type,
            title,
            ...(target.columnId === undefined ? {} : { columnId: target.columnId }),
            ...(target.epic ? { parent: target.epic } : {}),
          },
        }),
      ),
    onSuccess: (issue) => {
      setTitle("");
      void queryClient.invalidateQueries();
      props.onCreated(issue);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim()) create.mutate();
  };

  return (
    <form
      onSubmit={submit}
      aria-label="Quick create"
      className="flex flex-col gap-1 rounded-lg border border-dashed border-border px-3 py-2"
    >
      <div className="flex items-center gap-2 text-sm">
        <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <select
          aria-label="Ticket type"
          value={type}
          onChange={(e) => setType(e.target.value as TicketType)}
          className="rounded-md border border-input bg-background px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {TICKET_TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input
          aria-label="New issue title"
          placeholder="Type a title and press Enter"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          disabled={create.isPending}
          aria-invalid={!!create.error}
          aria-describedby="quick-create-where quick-create-error"
          className="min-w-0 flex-1 bg-transparent py-1 outline-none placeholder:text-muted-foreground"
        />
        <span id="quick-create-where" className="shrink-0 text-xs text-muted-foreground">
          {target.columnName ? `In ${target.columnName}` : DEFAULT_PLACE}
          {target.epic ? ` · under ${target.epic}` : ""}
        </span>
      </div>
      {create.error && (
        <p id="quick-create-error" role="alert" className="text-xs text-destructive">
          {create.error.message}
        </p>
      )}
    </form>
  );
}
