import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, ok } from "@/lib/api.ts";
import { type Board, type Label, labelColorsQuery, labelsQuery } from "@/lib/queries.ts";
import { buttonClass, InlineError, inputClass, Section, useSettingsWrite } from "./settings-ui.tsx";

type Colors = { name: string; hex: string }[];

function Swatch({ hex }: { hex: string }) {
  return (
    <span aria-hidden className="size-4 shrink-0 rounded-full border" style={{ background: hex }} />
  );
}

/** A colour picker over the named colours; a hex set through the API shows as itself. */
function ColorSelect(props: {
  label: string;
  value: string;
  colors: Colors;
  onChange: (value: string) => void;
}) {
  const named = props.colors.some((c) => c.hex === props.value);
  return (
    <select
      aria-label={props.label}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      className={inputClass}
    >
      {!named && props.value && <option value={props.value}>{props.value}</option>}
      {props.colors.map((c) => (
        <option key={c.name} value={c.hex}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

function LabelRow({ board, label, colors }: { board: Board; label: Label; colors: Colors }) {
  const [name, setName] = useState(label.name);
  const archived = label.archivedAt !== null;
  const update = useSettingsWrite(
    async (json: { name?: string; color?: string; archived?: boolean }) =>
      ok<Label>(
        await api.boards[":key"].labels[":id"].$patch({
          param: { key: board.key, id: String(label.id) },
          json,
        }),
      ),
  );

  return (
    <li aria-label={label.name} className="flex flex-col gap-1 py-2">
      <div className="flex items-center gap-2">
        <Swatch hex={label.color} />
        <input
          aria-label={`Name of ${label.name}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={`${inputClass} flex-1 ${archived ? "text-muted-foreground line-through" : ""}`}
        />
        <ColorSelect
          label={`Colour of ${label.name}`}
          value={label.color}
          colors={colors}
          onChange={(color) => update.mutate({ color })}
        />
        <button
          type="button"
          disabled={name === label.name}
          onClick={() => update.mutate({ name })}
          className={buttonClass}
        >
          Rename
        </button>
        <button
          type="button"
          onClick={() => update.mutate({ archived: !archived })}
          className={buttonClass}
        >
          {archived ? "Restore" : "Archive"}
        </button>
      </div>
      <InlineError error={update.error} />
    </li>
  );
}

/** A board's labels: add, rename, recolour, archive and restore. */
export function LabelSettings({ board }: { board: Board }) {
  const labels = useQuery(labelsQuery(board.key));
  const colors = useQuery(labelColorsQuery).data ?? [];
  const [name, setName] = useState("");
  const [color, setColor] = useState("");
  const add = useSettingsWrite(async () =>
    ok<Label>(
      await api.boards[":key"].labels.$post({
        param: { key: board.key },
        json: { name, ...(color ? { color } : {}) },
      }),
    ),
  );

  return (
    <Section title="Labels">
      {labels.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No labels on this board yet.</p>
      )}
      <ul aria-label="Labels" className="divide-y">
        {labels.data?.map((l) => (
          <LabelRow
            key={`${l.id}-${l.name}-${l.color}-${l.archivedAt}`}
            board={board}
            label={l}
            colors={colors}
          />
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(undefined, {
            onSuccess: () => {
              setName("");
              setColor("");
            },
          });
        }}
        className="flex items-end gap-2 border-t pt-3"
      >
        <label className="flex flex-1 flex-col gap-1 text-sm">
          New label
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Colour
          <select
            aria-label="New label colour"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            className={inputClass}
          >
            <option value="">Random</option>
            {colors.map((c) => (
              <option key={c.name} value={c.hex}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={add.isPending} className={buttonClass}>
          Add label
        </button>
      </form>
      <InlineError error={add.error} />
    </Section>
  );
}
