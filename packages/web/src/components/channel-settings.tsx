import { queryOptions, useQuery } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import type { Board } from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";
import {
  buttonClass,
  InlineError,
  inputClass,
  primaryClass,
  Section,
  useSettingsWrite,
} from "./settings-ui.tsx";

type ChannelRoute = (typeof api.boards)[":key"]["channels"];
export type Channel = InferResponseType<ChannelRoute["$get"], 200>["channels"][number];
type Attempt = InferResponseType<ChannelRoute[":id"]["attempts"]["$get"], 200>["attempts"][number];
type TestResult = InferResponseType<ChannelRoute[":id"]["test"]["$post"], 200>;
type Kind = Channel["kind"];
type Event = Channel["events"][number];

type KindInfo = { value: Kind; label: string; secret: string; placeholder: string };
const KINDS: [KindInfo, ...KindInfo[]] = [
  {
    value: "discord",
    label: "Discord webhook",
    secret: "Webhook URL",
    placeholder: "https://discord.com/api/webhooks/...",
  },
  { value: "telegram", label: "Telegram chat", secret: "Bot token", placeholder: "123456:ABC..." },
  {
    value: "webhook",
    label: "Generic webhook",
    secret: "Webhook URL",
    placeholder: "https://example.com/ashlog",
  },
];
const EVENTS: { value: Event; label: string }[] = [
  { value: "question_asked", label: "New questions" },
  { value: "run_stale", label: "Run stale" },
  { value: "run_dead", label: "Run dead" },
  { value: "github_connection_failing", label: "GitHub connection failing" },
  { value: "ci_failure_reported", label: "CI failure reported" },
];
/**
 * On in a new channel. The GitHub event is not about this board, and CI failures
 * are off until someone asks for them (ADR 0016), so both are opt-in.
 */
const DEFAULT_EVENTS: Event[] = ["question_asked", "run_stale", "run_dead"];
const PURPOSES: Record<Attempt["purpose"], string> = {
  question_asked: "New question",
  run_stale: "Run stale",
  run_dead: "Run dead",
  github_connection_failing: "GitHub connection failing",
  ci_failure_reported: "CI failure reported",
  test: "Test message",
};
const kindOf = (kind: Kind) => KINDS.find((k) => k.value === kind) ?? KINDS[0];
const SECRET_HINT = "Or env:ASHLOG_SECRET_<NAME> to read it from the server. Never shown again.";

const channelsQuery = (key: string) =>
  queryOptions({
    queryKey: ["boards", key, "channels"],
    queryFn: async () =>
      (
        await ok<{ channels: Channel[] }>(
          await api.boards[":key"].channels.$get({ param: { key } }),
        )
      ).channels,
  });

const attemptsQuery = (key: string, id: number) =>
  queryOptions({
    queryKey: ["boards", key, "channels", id, "attempts"],
    queryFn: async () =>
      (
        await ok<{ attempts: Attempt[] }>(
          await api.boards[":key"].channels[":id"].attempts.$get({
            param: { key, id: String(id) },
          }),
        )
      ).attempts,
  });

/** Event checkboxes; at least one must stay on (the core refuses none). */
function EventsField(props: { value: Event[]; onChange: (events: Event[]) => void }) {
  return (
    <fieldset className="flex flex-col gap-1 text-sm">
      <legend className="mb-1">Events</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {EVENTS.map((e) => (
          <label key={e.value} className="flex items-center gap-2">
            <input
              type="checkbox"
              className="accent-primary"
              checked={props.value.includes(e.value)}
              onChange={(ev) =>
                props.onChange(
                  ev.target.checked
                    ? [...props.value, e.value]
                    : props.value.filter((v) => v !== e.value),
                )
              }
            />
            {e.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A generic webhook's signing secret, shown this once with a copy button. */
function SigningSecret(props: { channel: string; secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(props.secret).catch(() => undefined);
    setCopied(true);
  };
  return (
    <section
      aria-label="New signing secret"
      className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950"
    >
      <p className="text-sm">
        Signing secret for <span className="font-medium">{props.channel}</span>. Your receiver
        checks the Ashlog-Signature header with it.
      </p>
      <div className="flex gap-2">
        <input
          readOnly
          aria-label="Signing secret"
          value={props.secret}
          onFocus={(e) => e.target.select()}
          className={`${inputClass} flex-1 font-mono text-xs`}
        />
        <button
          type="button"
          onClick={copy}
          className={`${buttonClass} flex items-center gap-1.5 bg-background`}
        >
          {copied ? (
            <Check className="size-4" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="flex gap-2 text-xs text-amber-900 dark:text-amber-200">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        This is the only time it is shown. If you lose it, rotate it for a new one.
      </p>
      <button type="button" onClick={props.onDone} className={`${primaryClass} self-end`}>
        Done
      </button>
    </section>
  );
}

/** Add a channel: kind, name, secret, the Telegram chat and its events. */
function AddChannelForm(props: {
  board: Board;
  onAdded: (channel: Channel) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<Kind>("discord");
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [chatId, setChatId] = useState("");
  const [events, setEvents] = useState<Event[]>(DEFAULT_EVENTS);
  const add = useSettingsWrite(async () =>
    ok<Channel>(
      await api.boards[":key"].channels.$post({
        param: { key: props.board.key },
        json: { kind, name, secret, events, ...(kind === "telegram" ? { chatId } : {}) },
      }),
    ),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate(undefined, { onSuccess: props.onAdded });
  };
  const k = kindOf(kind);
  return (
    <form onSubmit={submit} aria-label="New channel" className="flex flex-col gap-3 border-t pt-3">
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Kind
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
            className={inputClass}
          >
            {KINDS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm">
          Name
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Questions"
            className={inputClass}
          />
        </label>
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <label className="flex flex-col gap-1">
          {k.secret}
          <input
            required
            type="password"
            autoComplete="off"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={k.placeholder}
            aria-describedby="new-channel-secret-hint"
            className={inputClass}
          />
        </label>
        <span id="new-channel-secret-hint" className="text-xs text-muted-foreground">
          {SECRET_HINT}
        </span>
      </div>
      {kind === "telegram" && (
        <label className="flex flex-col gap-1 text-sm">
          Chat id
          <input
            required
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
            placeholder="-1001234567890 or @channelname"
            className={inputClass}
          />
        </label>
      )}
      <EventsField value={events} onChange={setEvents} />
      <InlineError error={add.error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={props.onCancel} className={buttonClass}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={add.isPending || events.length === 0}
          className={primaryClass}
        >
          Add channel
        </button>
      </div>
    </form>
  );
}

/** Edit in place: only the fields that changed are sent; a blank secret keeps the old one. */
function EditChannelForm(props: { board: Board; channel: Channel; onDone: () => void }) {
  const { channel } = props;
  const [name, setName] = useState(channel.name);
  const [events, setEvents] = useState<Event[]>(channel.events);
  const [chatId, setChatId] = useState(channel.chatId ?? "");
  const [secret, setSecret] = useState("");
  const save = useSettingsWrite(async () =>
    ok<Channel>(
      await api.boards[":key"].channels[":id"].$patch({
        param: { key: props.board.key, id: String(channel.id) },
        json: {
          ...(name !== channel.name ? { name } : {}),
          ...(events.join() !== channel.events.join() ? { events } : {}),
          ...(channel.kind === "telegram" && chatId !== channel.chatId ? { chatId } : {}),
          ...(secret ? { secret } : {}),
        },
      }),
    ),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(undefined, { onSuccess: props.onDone });
  };
  return (
    <form onSubmit={submit} aria-label={`Edit ${channel.name}`} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        New {kindOf(channel.kind).secret.toLowerCase()}
        <input
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder="Leave blank to keep the saved one"
          className={inputClass}
        />
      </label>
      {channel.kind === "telegram" && (
        <label className="flex flex-col gap-1 text-sm">
          Chat id
          <input
            required
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
            className={inputClass}
          />
        </label>
      )}
      <EventsField value={events} onChange={setEvents} />
      <InlineError error={save.error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={props.onDone} className={buttonClass}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={save.isPending || events.length === 0}
          className={primaryClass}
        >
          Save
        </button>
      </div>
    </form>
  );
}

/** A channel's last delivery attempts, newest first. */
function Attempts({ board, channel }: { board: Board; channel: Channel }) {
  const attempts = useQuery(attemptsQuery(board.key, channel.id));
  const now = new Date();
  if (attempts.isError) return <InlineError error={attempts.error} />;
  if (attempts.data?.length === 0) {
    return <p className="text-xs text-muted-foreground">No delivery attempts yet.</p>;
  }
  return (
    <table aria-label={`Recent attempts for ${channel.name}`} className="w-full text-left text-xs">
      <thead className="text-muted-foreground">
        <tr>
          <th className="py-1 pr-3 font-medium">Message</th>
          <th className="py-1 pr-3 font-medium">Try</th>
          <th className="py-1 pr-3 font-medium">Status</th>
          <th className="py-1 font-medium">When</th>
        </tr>
      </thead>
      <tbody>
        {attempts.data?.map((a) => (
          <tr key={a.id} className="border-t align-top">
            <td className="py-1 pr-3">
              {PURPOSES[a.purpose]}
              {a.issueKey && <span className="ml-1 font-mono">{a.issueKey}</span>}
            </td>
            <td className="py-1 pr-3">{a.attempt}</td>
            <td className={`py-1 pr-3 ${a.ok ? "" : "text-destructive"}`}>
              {a.ok ? `Delivered (${a.status})` : `Failed: ${a.error ?? a.status}`}
            </td>
            <td className="py-1 whitespace-nowrap">
              <time dateTime={a.at} title={a.at}>
                {ago(a.at, now)}
              </time>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ChannelItem(props: {
  board: Board;
  channel: Channel;
  onSigningSecret: (secret: string) => void;
}) {
  const { board, channel } = props;
  const param = { key: board.key, id: String(channel.id) };
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [showAttempts, setShowAttempts] = useState(false);
  const [result, setResult] = useState<TestResult>();
  const test = useSettingsWrite(async () =>
    ok<TestResult>(await api.boards[":key"].channels[":id"].test.$post({ param })),
  );
  // The new secret is passed on inside the write: the refetch after it remounts
  // this item (its key has updatedAt), which drops a callback given to mutate.
  const rotate = useSettingsWrite(async () => {
    const { signingSecret } = await ok<Channel>(
      await api.boards[":key"].channels[":id"].$patch({
        param,
        json: { rotateSigningSecret: true },
      }),
    );
    if (signingSecret) props.onSigningSecret(signingSecret);
  });
  const remove = useSettingsWrite(async () => {
    const res = await api.boards[":key"].channels[":id"].$delete({ param });
    if (!res.ok) await ok(res);
  });
  const sendTest = () =>
    test.mutate(undefined, {
      onSuccess: (r) => {
        setResult(r);
        setShowAttempts(true);
      },
    });

  if (editing) {
    return (
      <li aria-label={channel.name} className="py-3">
        <EditChannelForm board={board} channel={channel} onDone={() => setEditing(false)} />
      </li>
    );
  }
  const events = EVENTS.filter((e) => channel.events.includes(e.value)).map((e) => e.label);
  return (
    <li aria-label={channel.name} className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{channel.name}</span>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
          {kindOf(channel.kind).label}
        </span>
        <span className="text-xs text-muted-foreground">
          {events.join(", ")}
          {channel.chatId && ` · chat ${channel.chatId}`} ·{" "}
          <span className="font-mono">{channel.secret}</span>
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={test.isPending} onClick={sendTest} className={buttonClass}>
          {test.isPending ? "Sending..." : "Send test"}
        </button>
        <button type="button" onClick={() => setEditing(true)} className={buttonClass}>
          Edit
        </button>
        {channel.kind === "webhook" && (
          <button
            type="button"
            disabled={rotate.isPending}
            onClick={() => rotate.mutate()}
            className={buttonClass}
          >
            Rotate signing secret
          </button>
        )}
        <button
          type="button"
          aria-expanded={showAttempts}
          onClick={() => setShowAttempts(!showAttempts)}
          className={buttonClass}
        >
          Recent attempts
        </button>
        {removing ? (
          <span className="flex items-center gap-2 text-sm">
            Remove {channel.name} and its secret?
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
              className="rounded-md bg-destructive px-2.5 py-1.5 text-sm font-medium text-white"
            >
              Remove
            </button>
            <button type="button" onClick={() => setRemoving(false)} className={buttonClass}>
              Keep
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setRemoving(true)}
            className={`${buttonClass} text-destructive`}
          >
            Remove...
          </button>
        )}
      </div>
      {result && (
        <p role="status" className={`text-sm ${result.ok ? "" : "text-destructive"}`}>
          {result.ok
            ? `Test message delivered (${result.status}).`
            : `Test message failed: ${result.error ?? result.status}`}
        </p>
      )}
      <InlineError error={test.error ?? rotate.error ?? remove.error} />
      {showAttempts && <Attempts board={board} channel={channel} />}
    </li>
  );
}

/**
 * A board's notification channels (ADR 0005): list, add, edit, test, rotate a
 * webhook's signing secret, remove, and each channel's recent delivery attempts.
 */
export function ChannelSettings({ board }: { board: Board }) {
  const channels = useQuery(channelsQuery(board.key));
  const [adding, setAdding] = useState(false);
  const [signing, setSigning] = useState<{ channel: string; secret: string }>();
  // Shown at once; put back if the server refuses.
  const [allow, setAllow] = useState(board.allowPrivateDestinations);
  const allowPrivate = useSettingsWrite(async (allow: boolean) =>
    ok<Board>(
      await api.boards[":key"].$patch({
        param: { key: board.key },
        json: { allowPrivateDestinations: allow },
      }),
    ),
  );
  const added = (channel: Channel) => {
    setAdding(false);
    if (channel.signingSecret) setSigning({ channel: channel.name, secret: channel.signingSecret });
  };

  return (
    <Section title="Notification channels">
      <p className="text-sm text-muted-foreground">
        Where this board sends new questions, stale or dead runs and failing GitHub connections.
        Secrets are stored encrypted and never shown again.
      </p>
      {signing && (
        <SigningSecret
          channel={signing.channel}
          secret={signing.secret}
          onDone={() => setSigning(undefined)}
        />
      )}
      {channels.isError && <InlineError error={channels.error} />}
      {channels.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No channels on this board yet.</p>
      )}
      <ul aria-label="Channels" className="divide-y">
        {channels.data?.map((c) => (
          <ChannelItem
            key={`${c.id}-${c.updatedAt}`}
            board={board}
            channel={c}
            onSigningSecret={(secret) => setSigning({ channel: c.name, secret })}
          />
        ))}
      </ul>
      {adding ? (
        <AddChannelForm board={board} onAdded={added} onCancel={() => setAdding(false)} />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={`${buttonClass} self-start`}
        >
          Add channel
        </button>
      )}
      <label className="flex items-center gap-2 border-t pt-3 text-sm">
        <input
          type="checkbox"
          className="accent-primary"
          checked={allow}
          disabled={allowPrivate.isPending}
          onChange={(e) => {
            const next = e.target.checked;
            setAllow(next);
            allowPrivate.mutate(next, { onError: () => setAllow(!next) });
          }}
        />
        Allow private addresses, for a receiver on your home network
      </label>
      <InlineError error={allowPrivate.error} />
    </Section>
  );
}
