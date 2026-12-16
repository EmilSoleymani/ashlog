import { countWords, issueKeysIn, UPDATE_WORD_LIMIT } from "@ashlog/core/update-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, User } from "lucide-react";
import { useId, useState } from "react";
import { MarkdownText } from "@/components/issue-view.tsx";
import { InlineError, inputClass, primaryClass } from "@/components/settings-ui.tsx";
import { ApiError, api, ok } from "@/lib/api.ts";
import { type EpicNote, epicNotesQuery, issueQuery } from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";

// The Updates view of the epic page and the latest Update in its sidebar
// (docs/ui/epic-page.md, Update editor). Word counting and issue keys come
// from the core, so the meter agrees with the server.

export type Update = Extract<EpicNote, { kind: "update" }>;
type Health = Update["health"];

const HEALTH: Record<Health, { label: string; className: string }> = {
  on_track: { label: "On track", className: "bg-emerald-600 text-white" },
  at_risk: { label: "At risk", className: "bg-amber-500 text-black" },
  off_track: { label: "Off track", className: "bg-destructive text-white" },
};

export const isUpdate = (n: EpicNote): n is Update => n.kind === "update";

export function HealthBadge({ health }: { health: Health }) {
  const { label, className } = HEALTH[health];
  return (
    <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", className)}>{label}</span>
  );
}

/** Green, then amber past 85% of the limit, then red with "N over". */
export function WordMeter({ words, id }: { words: number; id?: string }) {
  const over = words - UPDATE_WORD_LIMIT;
  const tone =
    over > 0
      ? "over"
      : words > UPDATE_WORD_LIMIT * 0.85
        ? "near"
        : ("ok" as "ok" | "near" | "over");
  const color = { ok: "bg-emerald-600", near: "bg-amber-500", over: "bg-destructive" }[tone];
  const text = {
    ok: "text-emerald-700 dark:text-emerald-400",
    near: "text-amber-700 dark:text-amber-400",
    over: "text-destructive",
  }[tone];
  return (
    <div id={id} data-tone={tone} className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded bg-secondary" aria-hidden>
        <div
          className={cn("h-full", color)}
          style={{ width: `${Math.min(100, (words / UPDATE_WORD_LIMIT) * 100)}%` }}
        />
      </div>
      <span aria-live="polite" className={cn("text-xs tabular-nums", text)}>
        {words} / {UPDATE_WORD_LIMIT} words{over > 0 && `, ${over} over`}
      </span>
    </div>
  );
}

/** The issue keys typed in the body that name an issue; the rest are just text. */
async function existingKeys(
  queryClient: ReturnType<typeof useQueryClient>,
  body: string,
): Promise<string[]> {
  const found = await Promise.all(
    issueKeysIn(body).map((key) =>
      queryClient.fetchQuery(issueQuery(key)).then(
        () => key,
        (err: unknown) => {
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        },
      ),
    ),
  );
  return found.filter((k) => k !== null);
}

function UpdateEditor({ epicKey }: { epicKey: string }) {
  const id = useId();
  const [health, setHealth] = useState<Health | null>(null);
  const [body, setBody] = useState("");
  const queryClient = useQueryClient();
  const words = countWords(body);
  const post = useMutation({
    mutationFn: async () => {
      if (!health) return;
      const relatedIssues = await existingKeys(queryClient, body);
      return ok(
        await api.issues[":ref"].notes.$post({
          param: { ref: epicKey },
          json: { kind: "update", health, body, relatedIssues },
        }),
      );
    },
    onSuccess: async () => {
      setBody("");
      setHealth(null);
      await queryClient.invalidateQueries({ queryKey: ["issues", epicKey] });
    },
  });
  const ready = health !== null && words >= 1 && words <= UPDATE_WORD_LIMIT;

  return (
    <form
      aria-label="New update"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) post.mutate();
      }}
      className="flex flex-col gap-2.5 rounded-md border border-border p-3"
    >
      <fieldset className="flex flex-wrap items-center gap-3">
        <legend className="mb-1 text-xs font-medium">Health</legend>
        {(Object.keys(HEALTH) as Health[]).map((h) => (
          <label key={h} className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name={`${id}-health`}
              value={h}
              checked={health === h}
              onChange={() => setHealth(h)}
              className="accent-primary"
            />
            {HEALTH[h].label}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-body`} className="text-xs font-medium">
          Update
        </label>
        <textarea
          id={`${id}-body`}
          value={body}
          rows={6}
          aria-describedby={`${id}-meter ${id}-hint`}
          aria-invalid={words > UPDATE_WORD_LIMIT || undefined}
          onChange={(e) => setBody(e.target.value)}
          className={cn(inputClass, "w-full")}
        />
        <WordMeter id={`${id}-meter`} words={words} />
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">
          Markdown. Issue keys you type, such as {epicKey}, become related issues.
        </span>
      </div>
      <div>
        <button type="submit" disabled={!ready || post.isPending} className={primaryClass}>
          Post update
        </button>
      </div>
      <InlineError error={post.error} />
    </form>
  );
}

function Author({ note }: { note: Update }) {
  const Icon = note.actor.kind === "agent" ? Bot : User;
  return (
    <span className="flex items-center gap-1">
      <Icon className="size-3.5" aria-hidden />
      <span className="font-medium">{note.actor.id}</span>
    </span>
  );
}

function UpdateCard(props: { note: Update; boardKey: string; epicKey: string }) {
  const { note } = props;
  const created = new Date(note.createdAt);
  return (
    <article
      aria-label={`Update of ${created.toLocaleString()}`}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
    >
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <HealthBadge health={note.health} />
        <Author note={note} />
        <time
          dateTime={note.createdAt}
          title={created.toLocaleString()}
          className="text-muted-foreground"
        >
          {created.toLocaleDateString()} ({ago(created, new Date())}){note.editedAt && " (edited)"}
        </time>
      </header>
      <MarkdownText text={note.body} />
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

/** The Updates view: the editor on top, then the Updates newest first. */
export function EpicUpdates(props: { boardKey: string; epicKey: string }) {
  const query = useQuery(epicNotesQuery(props.epicKey));
  const updates = (query.data ?? []).filter(isUpdate);
  return (
    <div className="flex flex-col gap-3">
      <UpdateEditor epicKey={props.epicKey} />
      {query.isPending ? (
        <p className="text-sm text-muted-foreground">Loading the updates…</p>
      ) : query.isError ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load the updates: {query.error.message}
        </p>
      ) : updates.length === 0 ? (
        <p className="text-sm text-muted-foreground">No updates yet.</p>
      ) : (
        <ol aria-label="Updates" className="flex flex-col gap-3">
          {updates.map((note) => (
            <li key={note.id}>
              <UpdateCard note={note} boardKey={props.boardKey} epicKey={props.epicKey} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The sidebar's latest Update: its health, a few lines and a link to the Updates view. */
export function LatestUpdate(props: { boardKey: string; epicKey: string }) {
  const query = useQuery(epicNotesQuery(props.epicKey));
  const latest = query.data?.find(isUpdate);
  return (
    <section
      aria-label="Latest update"
      className="flex flex-col gap-1.5 border-t border-border pt-2.5"
    >
      <h2 className="text-xs font-medium text-muted-foreground">Latest update</h2>
      {latest ? (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <HealthBadge health={latest.health} />
            <span className="text-muted-foreground">
              {ago(new Date(latest.createdAt), new Date())}
            </span>
          </div>
          <p className="line-clamp-3 text-sm">{latest.body}</p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {query.isPending ? "Loading…" : "None yet."}
        </p>
      )}
      <Link
        to="/b/$key/epics/$epic"
        params={{ key: props.boardKey, epic: props.epicKey }}
        search={{ tab: "updates" }}
        className="text-xs underline"
      >
        {latest ? "All updates" : "Post an update"}
      </Link>
    </section>
  );
}
