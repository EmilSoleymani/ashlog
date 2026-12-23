import type { InferResponseType } from "hono/client";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import { ago } from "@/lib/time.ts";
import {
  buttonClass,
  InlineError,
  inputClass,
  primaryClass,
  useSettingsWrite,
} from "./settings-ui.tsx";

// Optional webhooks of a GitHub App connection (ADR 0006): turning them on with
// a public URL, what to paste into the App on GitHub, and the last delivery.

type Connection = InferResponseType<typeof api.github.connections.$get, 200>["connections"][number];
type Webhooks = NonNullable<Connection["webhooks"]>;
type Enabled = InferResponseType<(typeof api.github.connections)[":id"]["webhooks"]["$put"], 200>;

/** What the App subscribes to, as GitHub's Permissions & events page names them. */
const EVENTS = ["Pull request", "Pull request review", "Check suite", "Check run", "Status"];

/** A read-only value to paste into GitHub, with a copy button. */
function CopyField(props: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(props.value).catch(() => undefined);
    setCopied(true);
  };
  return (
    <div className="flex items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
        {props.label}
        <input
          readOnly
          value={props.value}
          onFocus={(e) => e.target.select()}
          className={`${inputClass} font-mono text-xs`}
        />
      </label>
      <button
        type="button"
        aria-label={`Copy ${props.label.toLowerCase()}`}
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
  );
}

/** What to do on GitHub; with a new secret, which is shown this once. */
function SetupSteps(props: {
  slug: string;
  url: string;
  secret: string | null;
  onDone: () => void;
}) {
  return (
    <section
      aria-label="Webhook setup on GitHub"
      className="flex flex-col gap-3 rounded-md border p-3 text-sm"
    >
      <ol className="flex list-decimal flex-col gap-1.5 pl-5">
        <li>
          On GitHub, open Settings, Developer settings, GitHub Apps and edit{" "}
          <span className="font-mono">{props.slug}</span>. For an organization's App, start from the
          organization's settings.
        </li>
        <li>
          Under Webhook, turn on Active and paste the webhook URL
          {props.secret ? " and secret" : ""} below. Save.
        </li>
        <li>Under Permissions & events, subscribe to {EVENTS.join(", ")}. Save.</li>
      </ol>
      <CopyField label="Webhook URL" value={props.url} />
      {props.secret && (
        <>
          <CopyField label="Webhook secret" value={props.secret} />
          <p className="flex gap-2 text-xs text-amber-900 dark:text-amber-200">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            This is the only time the secret is shown. If you lose it, make a new one.
          </p>
        </>
      )}
      <button type="button" onClick={props.onDone} className={`${primaryClass} self-end`}>
        Done
      </button>
    </section>
  );
}

/** The newest delivery, or that Ashlog still waits for the first. */
function LastDelivery({ delivery }: { delivery: Webhooks["lastDelivery"] }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!delivery) {
    return (
      <p className="text-sm text-muted-foreground">
        Webhooks are on. No delivery yet, so Ashlog keeps polling at its usual pace.
      </p>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      Webhooks are on. Last delivery: <span className="font-mono">{delivery.event}</span>
      {delivery.repo && (
        <>
          {" "}
          from <span className="font-mono">{delivery.repo}</span>
        </>
      )}
      ,{" "}
      <time dateTime={delivery.at} title={new Date(delivery.at).toLocaleString()}>
        {ago(delivery.at, now)}
      </time>
      .
    </p>
  );
}

/** An App connection's webhooks: off with a way to turn them on, or their state and controls. */
export function GitHubWebhooks({ connection }: { connection: Connection }) {
  const param = { id: String(connection.id) };
  const { app, webhooks } = connection;
  const [editing, setEditing] = useState(false);
  const [publicUrl, setPublicUrl] = useState("");
  /** The setup steps are open; `secret` only right after one was made. */
  const [setup, setSetup] = useState<{ secret: string | null } | null>(null);
  const enable = useSettingsWrite(async (json: { publicUrl: string; newSecret?: boolean }) =>
    ok<Enabled>(await api.github.connections[":id"].webhooks.$put({ param, json })),
  );
  const disable = useSettingsWrite(async () =>
    ok<Connection>(await api.github.connections[":id"].webhooks.$delete({ param })),
  );
  if (!app) return null;
  const enabled = ({ secret }: Enabled) => {
    setEditing(false);
    setSetup({ secret });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    enable.mutate({ publicUrl }, { onSuccess: enabled });
  };
  const edit = () => {
    setPublicUrl(webhooks ? new URL(webhooks.url).origin : "");
    setSetup(null);
    setEditing(true);
  };
  return (
    <section aria-label="Webhooks" className="flex flex-col gap-2">
      {webhooks && <LastDelivery delivery={webhooks.lastDelivery} />}
      {editing ? (
        <form
          onSubmit={submit}
          aria-label="Webhook address"
          className="flex flex-col gap-3 text-sm"
        >
          <p className="text-muted-foreground">
            With webhooks, GitHub tells Ashlog about pull requests and CI at once, and Ashlog polls
            only every 10 minutes to catch anything missed. GitHub must reach this Ashlog from the
            internet, for example through ngrok or Cloudflare Tunnel.
          </p>
          <label className="flex flex-col gap-1">
            Public URL
            <input
              required
              type="url"
              value={publicUrl}
              onChange={(e) => setPublicUrl(e.target.value)}
              placeholder="https://ashlog.example.com"
              className={inputClass}
            />
          </label>
          <InlineError error={enable.error} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className={buttonClass}>
              Cancel
            </button>
            <button type="submit" disabled={enable.isPending} className={primaryClass}>
              {webhooks ? "Save URL" : "Turn on webhooks"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {webhooks ? (
            <>
              {!setup && (
                <button
                  type="button"
                  onClick={() => setSetup({ secret: null })}
                  className={buttonClass}
                >
                  Setup steps
                </button>
              )}
              <button type="button" onClick={edit} className={buttonClass}>
                Change URL
              </button>
              <button
                type="button"
                disabled={enable.isPending}
                onClick={() =>
                  enable.mutate(
                    { publicUrl: new URL(webhooks.url).origin, newSecret: true },
                    { onSuccess: enabled },
                  )
                }
                className={buttonClass}
              >
                New secret
              </button>
              <button
                type="button"
                disabled={disable.isPending}
                onClick={() => disable.mutate(undefined, { onSuccess: () => setSetup(null) })}
                className={buttonClass}
              >
                Turn off webhooks
              </button>
              <InlineError error={enable.error ?? disable.error} />
            </>
          ) : (
            <button type="button" onClick={edit} className={buttonClass}>
              Set up webhooks
            </button>
          )}
        </div>
      )}
      {webhooks && setup && (
        <SetupSteps
          key={setup.secret}
          slug={app.slug}
          url={webhooks.url}
          secret={setup.secret}
          onDone={() => setSetup(null)}
        />
      )}
    </section>
  );
}
