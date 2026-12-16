import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { InferRequestType } from "hono/client";
import { Bot, User } from "lucide-react";
import { useId, useState } from "react";
import { FieldError } from "@/components/issue-edit.tsx";
import { MarkdownText } from "@/components/issue-view.tsx";
import { buttonClass, inputClass, primaryClass } from "@/components/settings-ui.tsx";
import { api, ok } from "@/lib/api.ts";
import { type EpicNote, type EpicNoteKind, epicNotesQuery } from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";

// The Decisions, Risks and Learnings views of the epic page
// (docs/ui/epic-page.md, Epic notes). Each lists its notes newest first with
// an Add … form on top; every note can be edited in the same form.

export type NoteKind = Exclude<EpicNoteKind, "update">;

type AddBody = InferRequestType<(typeof api.issues)[":ref"]["notes"]["$post"]>["json"];
type EditBody = InferRequestType<(typeof api.issues)[":ref"]["notes"][":id"]["$patch"]>["json"];

interface FieldSpec {
  name: string;
  label: string;
  input: "line" | "text" | "select";
  options?: Record<string, string>;
  optional?: boolean;
}

const LEVELS = { low: "Low", medium: "Medium", high: "High" };

export const STATES: Record<string, string> = {
  proposed: "Proposed",
  decided: "Decided",
  superseded: "Superseded",
  open: "Open",
  mitigated: "Mitigated",
  accepted: "Accepted",
  closed: "Closed",
};

const pick = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, STATES[k] ?? k]));

const KINDS: Record<NoteKind, { noun: string; fields: FieldSpec[] }> = {
  decision: {
    noun: "decision",
    fields: [
      { name: "title", label: "Title", input: "line" },
      { name: "what", label: "What was decided", input: "text" },
      { name: "why", label: "Why", input: "text" },
      { name: "alternatives", label: "Alternatives rejected", input: "text", optional: true },
      {
        name: "state",
        label: "State",
        input: "select",
        options: pick("proposed", "decided", "superseded"),
      },
    ],
  },
  risk: {
    noun: "risk",
    fields: [
      { name: "title", label: "Title", input: "line" },
      { name: "what", label: "What could go wrong", input: "text" },
      { name: "likelihood", label: "Likelihood", input: "select", options: LEVELS },
      { name: "impact", label: "Impact", input: "select", options: LEVELS },
      { name: "mitigation", label: "Mitigation", input: "text", optional: true },
      {
        name: "state",
        label: "State",
        input: "select",
        options: pick("open", "mitigated", "accepted", "closed"),
      },
    ],
  },
  learning: {
    noun: "learning",
    fields: [
      { name: "title", label: "Title", input: "line" },
      { name: "body", label: "Text", input: "text" },
    ],
  },
};

type Values = Record<string, string>;

function initialValues(kind: NoteKind, note?: EpicNote): Values {
  const values: Values = { relatedIssues: note?.relatedIssues.join(" ") ?? "" };
  for (const f of KINDS[kind].fields) {
    const current = note ? (note as Record<string, unknown>)[f.name] : undefined;
    values[f.name] =
      typeof current === "string" ? current : f.options ? (Object.keys(f.options)[0] ?? "") : "";
  }
  if (kind === "risk" && !note) {
    values.likelihood = "";
    values.impact = "";
  }
  return values;
}

/** Issue keys typed with spaces or commas between them. */
const relatedKeys = (text: string) =>
  text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((k) => k.toUpperCase());

function toBody(kind: NoteKind, values: Values) {
  const body: Record<string, unknown> = {};
  for (const f of KINDS[kind].fields) body[f.name] = values[f.name] ?? "";
  if (kind === "decision" && !String(body.alternatives).trim()) body.alternatives = null;
  return { ...body, relatedIssues: relatedKeys(values.relatedIssues ?? "") };
}

/** The add or edit form for one note; `note` set means edit. */
function NoteForm(props: { epicKey: string; kind: NoteKind; note?: EpicNote; onDone: () => void }) {
  const { epicKey, kind, note } = props;
  const spec = KINDS[kind];
  const id = useId();
  const [values, setValues] = useState(() => initialValues(kind, note));
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: async () => {
      const body = toBody(kind, values);
      const param = { ref: epicKey };
      return note
        ? ok(
            await api.issues[":ref"].notes[":id"].$patch({
              param: { ...param, id: String(note.id) },
              json: body as EditBody,
            }),
          )
        : ok(
            await api.issues[":ref"].notes.$post({
              param,
              json: { kind, ...body } as AddBody,
            }),
          );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["issues", epicKey] });
      props.onDone();
    },
  });
  const ready = spec.fields.every((f) => f.optional || (values[f.name] ?? "").trim());
  const set = (name: string, value: string) => setValues((v) => ({ ...v, [name]: value }));
  const title = note ? `Edit ${spec.noun}` : `Add ${spec.noun}`;

  return (
    <form
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
      className="flex flex-col gap-2.5 rounded-md border border-border p-3"
    >
      {spec.fields.map((f) => {
        const fieldId = `${id}-${f.name}`;
        const common = {
          id: fieldId,
          value: values[f.name] ?? "",
          required: !f.optional,
          className: cn(inputClass, "w-full"),
        };
        return (
          <div key={f.name} className="flex flex-col gap-1">
            <label htmlFor={fieldId} className="text-xs font-medium">
              {f.label}
              {f.optional && <span className="font-normal text-muted-foreground"> (optional)</span>}
            </label>
            {f.input === "line" ? (
              <input
                {...common}
                // biome-ignore lint/a11y/noAutofocus: the form opens on a click that asked for it.
                autoFocus={f.name === "title"}
                onChange={(e) => set(f.name, e.target.value)}
              />
            ) : f.input === "text" ? (
              <textarea {...common} rows={3} onChange={(e) => set(f.name, e.target.value)} />
            ) : (
              <select {...common} onChange={(e) => set(f.name, e.target.value)}>
                {values[f.name] === "" && <option value="">Choose…</option>}
                {Object.entries(f.options ?? {}).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-related`} className="text-xs font-medium">
          Related issues
          <span className="font-normal text-muted-foreground"> (optional)</span>
        </label>
        <input
          id={`${id}-related`}
          value={values.relatedIssues ?? ""}
          placeholder="ASH-12 ASH-14"
          aria-describedby={`${id}-related-hint`}
          onChange={(e) => set("relatedIssues", e.target.value)}
          className={cn(inputClass, "w-full font-mono")}
        />
        <span id={`${id}-related-hint`} className="text-xs text-muted-foreground">
          Issue keys on any board, separated by spaces or commas.
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={!ready || save.isPending} className={primaryClass}>
          {note ? "Save" : title}
        </button>
        <button type="button" onClick={props.onDone} className={buttonClass}>
          Cancel
        </button>
      </div>
      <FieldError error={save.error} />
    </form>
  );
}

/** Who wrote a note: a person, or an agent with its harness and session link. */
function Author({ note }: { note: EpicNote }) {
  const agent = note.actor.kind === "agent";
  const Icon = agent ? Bot : User;
  return (
    <span className="flex items-center gap-1">
      <Icon className="size-3.5" aria-hidden />
      <span className="font-medium">{note.actor.id}</span>
      {agent && note.harness && <span className="text-muted-foreground">via {note.harness}</span>}
      {agent && note.sessionLink && (
        <a href={note.sessionLink} className="underline" target="_blank" rel="noreferrer">
          session
        </a>
      )}
    </span>
  );
}

function Part({ label, text }: { label: string; text: string | null | undefined }) {
  if (!text?.trim()) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      <MarkdownText text={text} />
    </div>
  );
}

function NoteCard(props: {
  note: EpicNote;
  boardKey: string;
  epicKey: string;
  onEdit: () => void;
}) {
  const { note } = props;
  if (note.kind === "update") return null;
  const created = new Date(note.createdAt);
  return (
    <article
      aria-label={note.title}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
    >
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 font-medium">{note.title}</h3>
        {"state" in note && (
          <span className="rounded bg-secondary px-1.5 py-0.5 text-xs">{STATES[note.state]}</span>
        )}
        <button type="button" onClick={props.onEdit} className="text-xs underline">
          Edit<span className="sr-only"> {note.title}</span>
        </button>
      </header>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Author note={note} />
        <time
          dateTime={note.createdAt}
          title={created.toLocaleString()}
          className="text-muted-foreground"
        >
          {created.toLocaleDateString()} ({ago(created, new Date())}){note.editedAt && " (edited)"}
        </time>
      </div>
      {note.kind === "decision" && (
        <>
          <Part label="What was decided" text={note.what} />
          <Part label="Why" text={note.why} />
          <Part label="Alternatives rejected" text={note.alternatives} />
        </>
      )}
      {note.kind === "risk" && (
        <>
          <p className="text-xs">
            Likelihood <strong>{LEVELS[note.likelihood]}</strong> · Impact{" "}
            <strong>{LEVELS[note.impact]}</strong>
          </p>
          <Part label="What could go wrong" text={note.what} />
          <Part label="Mitigation" text={note.mitigation} />
        </>
      )}
      {note.kind === "learning" && <MarkdownText text={note.body} />}
      {note.relatedIssues.length > 0 && (
        <ul aria-label="Related issues" className="flex flex-wrap items-center gap-2 text-xs">
          <li className="text-muted-foreground">Related:</li>
          {note.relatedIssues.map((key) => (
            <li key={key}>
              <Link
                to="/b/$key/epics/$epic"
                params={{ key: props.boardKey, epic: props.epicKey }}
                search={(prev) => ({ ...prev, issue: key })}
                className="font-mono hover:underline"
              >
                {key}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

const PLURAL: Record<NoteKind, string> = {
  decision: "decisions",
  risk: "risks",
  learning: "learnings",
};

/** One note view: Add … on top, then the kind's notes newest first. */
export function EpicNotes(props: { boardKey: string; epicKey: string; kind: NoteKind }) {
  const { epicKey, kind } = props;
  const query = useQuery(epicNotesQuery(epicKey));
  // "new" while adding, a note id while editing that note.
  const [editing, setEditing] = useState<"new" | number | null>(null);
  const notes = (query.data ?? []).filter((n) => n.kind === kind);
  const noun = KINDS[kind].noun;

  return (
    <div className="flex flex-col gap-3">
      {editing === "new" ? (
        <NoteForm epicKey={epicKey} kind={kind} onDone={() => setEditing(null)} />
      ) : (
        <div>
          <button type="button" onClick={() => setEditing("new")} className={buttonClass}>
            Add {noun}
          </button>
        </div>
      )}
      {query.isPending ? (
        <p className="text-sm text-muted-foreground">Loading the {PLURAL[kind]}…</p>
      ) : query.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load the {PLURAL[kind]}: {query.error.message}
        </p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No {PLURAL[kind]} yet.</p>
      ) : (
        <ol aria-label={PLURAL[kind]} className="flex flex-col gap-3">
          {notes.map((note) => (
            <li key={note.id}>
              {editing === note.id ? (
                <NoteForm
                  epicKey={epicKey}
                  kind={kind}
                  note={note}
                  onDone={() => setEditing(null)}
                />
              ) : (
                <NoteCard
                  note={note}
                  boardKey={props.boardKey}
                  epicKey={epicKey}
                  onEdit={() => setEditing(note.id)}
                />
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
