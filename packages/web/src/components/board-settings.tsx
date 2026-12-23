import { boardKeyProblem } from "@ashlog/core/board-key";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import type { Board, Column } from "@/lib/queries.ts";
import {
  buttonClass,
  InlineError,
  inputClass,
  primaryClass,
  Section,
  useSettingsWrite,
} from "./settings-ui.tsx";

/** Create a board: its key is checked as it is typed, by the core's own rule. */
export function NewBoardForm({ focus }: { focus: boolean }) {
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const keyRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const create = useSettingsWrite(async () =>
    ok<Board>(await api.boards.$post({ json: { key, name } })),
  );
  useEffect(() => {
    if (focus) keyRef.current?.focus();
  }, [focus]);

  const problem = key ? boardKeyProblem(key) : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate(undefined, {
      onSuccess: (board) => navigate({ to: "/b/$key/list", params: { key: board.key } }),
    });
  };

  return (
    <Section title="New board">
      <form onSubmit={submit} className="flex flex-wrap items-start gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Key
          <input
            ref={keyRef}
            value={key}
            onChange={(e) => setKey(e.target.value.toUpperCase())}
            placeholder="ASH"
            required
            aria-invalid={!!problem}
            aria-describedby="new-board-key-hint"
            className={`${inputClass} w-32 font-mono`}
          />
          <span
            id="new-board-key-hint"
            className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
          >
            {problem ?? "2-10 capitals and digits. It never changes."}
          </span>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className={inputClass}
          />
        </label>
        <button
          type="submit"
          disabled={!!problem || create.isPending}
          className={`${primaryClass} mt-6`}
        >
          Create board
        </button>
      </form>
      <InlineError error={create.error} />
    </Section>
  );
}

/** Done on merge (ADR 0007): on by default; the new value shows while it saves and reverts if refused. */
function DoneOnMerge({ board }: { board: Board }) {
  const [saving, setSaving] = useState<boolean | null>(null);
  const toggle = useSettingsWrite(async (doneOnMerge: boolean) =>
    ok<Board>(
      await api.boards[":key"].$patch({ param: { key: board.key }, json: { doneOnMerge } }),
    ),
  );
  return (
    <div className="flex flex-col gap-1 border-t pt-3">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="accent-primary"
          checked={saving ?? board.doneOnMerge}
          disabled={saving !== null}
          aria-describedby="done-on-merge-hint"
          onChange={(e) => {
            setSaving(e.target.checked);
            toggle.mutate(e.target.checked, { onSettled: () => setSaving(null) });
          }}
        />
        Move issues to Done on merge
      </label>
      <p id="done-on-merge-hint" className="text-xs text-muted-foreground">
        An issue in review moves to Done once all its linked pull requests are closed and at least
        one was merged.
      </p>
      <InlineError error={toggle.error} />
    </div>
  );
}

/** Rename, set done on merge for, or archive the board picked in Settings. */
export function BoardDetails({ board, onArchived }: { board: Board; onArchived: () => void }) {
  const [name, setName] = useState(board.name);
  const [confirming, setConfirming] = useState(false);
  const rename = useSettingsWrite(async () =>
    ok<Board>(await api.boards[":key"].$patch({ param: { key: board.key }, json: { name } })),
  );
  const archive = useSettingsWrite(async () =>
    ok<Board>(await api.boards[":key"].archive.$post({ param: { key: board.key } })),
  );

  return (
    <Section title="Board">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate();
        }}
        className="flex items-end gap-2"
      >
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Board name
          <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
        </label>
        <button type="submit" disabled={name === board.name} className={buttonClass}>
          Rename board
        </button>
      </form>
      <InlineError error={rename.error} />
      <DoneOnMerge board={board} />
      <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
        {confirming ? (
          <>
            <span>Archive {board.key}? It and its issues leave every list.</span>
            <button
              type="button"
              onClick={() => archive.mutate(undefined, { onSuccess: onArchived })}
              className={`${buttonClass} border-destructive text-destructive`}
            >
              Confirm archive
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={buttonClass}>
              Keep it
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className={buttonClass}>
            Archive board
          </button>
        )}
      </div>
      <InlineError error={archive.error} />
    </Section>
  );
}

const CATEGORIES = [
  ["backlog", "Backlog"],
  ["todo", "Todo"],
  ["in_progress", "In progress"],
  ["in_review", "In review"],
  ["done", "Done"],
  ["canceled", "Canceled"],
] as const;
type Category = (typeof CATEGORIES)[number][0];
const categoryName = (c: string) => CATEGORIES.find(([v]) => v === c)?.[1] ?? c;

function ColumnRow({ board, column, last }: { board: Board; column: Column; last: number }) {
  const [name, setName] = useState(column.name);
  const param = { key: board.key, id: String(column.id) };
  const update = useSettingsWrite(async (json: { name?: string; position?: number }) =>
    ok<Column>(await api.boards[":key"].columns[":id"].$patch({ param, json })),
  );
  const remove = useSettingsWrite(async () => {
    const res = await api.boards[":key"].columns[":id"].$delete({ param });
    if (!res.ok) await ok(res);
  });
  const move = (position: number) => update.mutate({ position });

  return (
    <li aria-label={column.name} className="flex flex-col gap-1 py-2">
      <div className="flex items-center gap-2">
        <input
          aria-label={`Name of ${column.name}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={`${inputClass} flex-1`}
        />
        <span className="w-24 text-xs text-muted-foreground">{categoryName(column.category)}</span>
        <button
          type="button"
          disabled={name === column.name}
          onClick={() => update.mutate({ name })}
          className={buttonClass}
        >
          Rename
        </button>
        <button
          type="button"
          aria-label={`Move ${column.name} left`}
          disabled={column.position === 0}
          onClick={() => move(column.position - 1)}
          className={buttonClass}
        >
          <ArrowLeft className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`Move ${column.name} right`}
          disabled={column.position === last}
          onClick={() => move(column.position + 1)}
          className={buttonClass}
        >
          <ArrowRight className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`Remove ${column.name}`}
          onClick={() => remove.mutate()}
          className={buttonClass}
        >
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
      <InlineError error={update.error ?? remove.error} />
    </li>
  );
}

/** A board's columns left to right: rename, reorder, remove, and add one with its category. */
export function ColumnSettings({ board }: { board: Board }) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<Category>("todo");
  const add = useSettingsWrite(async () =>
    ok<Column>(
      await api.boards[":key"].columns.$post({
        param: { key: board.key },
        json: { name, category },
      }),
    ),
  );
  const columns = [...board.columns].sort((a, b) => a.position - b.position);

  return (
    <Section title="Columns">
      <ol aria-label="Columns" className="divide-y">
        {columns.map((c) => (
          // Keyed by name and place too, so the row's draft name resets after a save.
          <ColumnRow
            key={`${c.id}-${c.name}-${c.position}`}
            board={board}
            column={c}
            last={columns.length - 1}
          />
        ))}
      </ol>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(undefined, { onSuccess: () => setName("") });
        }}
        className="flex items-end gap-2 border-t pt-3"
      >
        <label className="flex flex-1 flex-col gap-1 text-sm">
          New column
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Status category
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as Category)}
            className={inputClass}
          >
            {CATEGORIES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={add.isPending} className={buttonClass}>
          Add column
        </button>
      </form>
      <InlineError error={add.error} />
    </Section>
  );
}
