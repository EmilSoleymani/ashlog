import { queryOptions, useQuery } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { CircleAlert, ShieldAlert, TriangleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import { ago } from "@/lib/time.ts";
import { AppActions, CreateAppForm } from "./github-app.tsx";
import { GitHubWebhooks } from "./github-webhooks.tsx";
import { WriteBack } from "./github-write-back.tsx";
import {
  buttonClass,
  InlineError,
  inputClass,
  primaryClass,
  Section,
  useSettingsWrite,
} from "./settings-ui.tsx";

type Connection = InferResponseType<typeof api.github.connections.$get, 200>["connections"][number];

const TOKEN_HINT =
  "A fine-grained token (github_pat_...) with an expiry, and read-only permissions unless this " +
  "connection writes to GitHub, or " +
  "env:ASHLOG_SECRET_<NAME> to read it from the server. Never shown again.";

export const connectionsQuery = queryOptions({
  queryKey: ["github", "connections"],
  queryFn: async () =>
    (await ok<{ connections: Connection[] }>(await api.github.connections.$get())).connections,
  // Nothing announces a sync, a missing permission or a webhook delivery, so an open page looks for them:
  // the poller syncs every minute, and deliveries come at any time.
  refetchInterval: (query) => (query.state.data?.some((c) => c.webhooks) ? 5_000 : 30_000),
});

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Warnings the failure already tells, with what to do about it. */
const SAID_BY_FAILURE: Partial<Record<string, string>> = {
  token_expired: "expired",
  app_uninstalled: "not_installed",
};

/** When the connection last synced, and why it fails when it does. */
function Health({ connection }: { connection: Connection }) {
  const { failure, lastSyncedAt } = connection;
  const synced = lastSyncedAt ? (
    <>
      Last synced <time dateTime={lastSyncedAt}>{ago(lastSyncedAt, new Date())}</time>
    </>
  ) : (
    "Not synced yet"
  );
  if (!failure) return <p className="text-xs text-muted-foreground">{synced}</p>;
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>
        <p>
          <span className="font-medium">Failing.</span> {failure.message}
        </p>
        <p className="text-xs">
          {synced} · Failing since{" "}
          <time dateTime={failure.since}>{ago(failure.since, new Date())}</time>
        </p>
      </div>
    </div>
  );
}

/** The token field and its hint, shared by Add and Replace. */
function TokenField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <label className="flex flex-col gap-1">
        {props.label}
        <input
          required
          type="password"
          autoComplete="off"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder="github_pat_..."
          aria-describedby={`${props.id}-hint`}
          className={inputClass}
        />
      </label>
      <span id={`${props.id}-hint`} className="text-xs text-muted-foreground">
        {TOKEN_HINT}
      </span>
    </div>
  );
}

/** Add a token connection; Ashlog checks the token with GitHub before saving it. */
function AddConnectionForm(props: { onDone: () => void }) {
  const [token, setToken] = useState("");
  const add = useSettingsWrite(async () =>
    ok<Connection>(await api.github.connections.$post({ json: { token } })),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate(undefined, { onSuccess: props.onDone });
  };
  return (
    <form onSubmit={submit} aria-label="New GitHub connection" className="flex flex-col gap-3">
      <TokenField
        id="new-github-token"
        label="Personal access token"
        value={token}
        onChange={setToken}
      />
      <InlineError error={add.error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={props.onDone} className={buttonClass}>
          Cancel
        </button>
        <button type="submit" disabled={add.isPending} className={primaryClass}>
          {add.isPending ? "Checking with GitHub..." : "Add connection"}
        </button>
      </div>
    </form>
  );
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const param = { id: String(connection.id) };
  const [replacing, setReplacing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [token, setToken] = useState("");
  const replace = useSettingsWrite(async () =>
    ok<Connection>(await api.github.connections[":id"].$patch({ param, json: { token } })),
  );
  const remove = useSettingsWrite(async () => {
    const res = await api.github.connections[":id"].$delete({ param });
    if (!res.ok) await ok(res);
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    replace.mutate(undefined, {
      onSuccess: () => {
        setReplacing(false);
        setToken("");
      },
    });
  };
  const app = connection.app;
  const said = SAID_BY_FAILURE[connection.failure?.code ?? ""];
  const warnings = connection.warnings.filter((w) => w.code !== said);
  const name = `${connection.account} ${app ? "app" : "token"}`;
  const repos = `${connection.repos.length} repo${connection.repos.length === 1 ? "" : "s"}`;
  return (
    <li aria-label={name} className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{connection.account}</span>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
          {app
            ? "GitHub App"
            : connection.tokenType === "classic"
              ? "Classic token"
              : "Fine-grained token"}
        </span>
        {app ? (
          <span className="text-xs text-muted-foreground">
            <a href={app.url} className="font-mono underline-offset-2 hover:underline">
              {app.slug}
            </a>{" "}
            · {app.installed ? repos : "Not installed"}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            {connection.expiresAt ? `Expires ${dateOf(connection.expiresAt)}` : "Never expires"} ·{" "}
            {repos} · <span className="font-mono">{connection.token}</span>
          </span>
        )}
      </div>
      <Health connection={connection} />
      {warnings.map((w) =>
        w.severity === "danger" ? (
          <p
            key={w.code}
            role="alert"
            className="flex gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
          >
            <ShieldAlert className="size-4 shrink-0" aria-hidden />
            {w.message}
          </p>
        ) : (
          <p key={w.code} className="flex gap-2 text-sm text-amber-900 dark:text-amber-200">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            {w.message}
          </p>
        ),
      )}
      {connection.repos.length > 0 && (
        <p className="text-xs text-muted-foreground">{connection.repos.join(", ")}</p>
      )}
      {app && <GitHubWebhooks connection={connection} />}
      <WriteBack connection={connection} />
      {replacing ? (
        <form onSubmit={submit} aria-label={`Replace ${name}`} className="flex flex-col gap-3">
          <TokenField
            id={`replace-${connection.id}`}
            label="New token"
            value={token}
            onChange={setToken}
          />
          <InlineError error={replace.error} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReplacing(false)} className={buttonClass}>
              Cancel
            </button>
            <button type="submit" disabled={replace.isPending} className={primaryClass}>
              {replace.isPending ? "Checking with GitHub..." : "Replace token"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {app ? (
            <AppActions connection={connection} />
          ) : (
            <button type="button" onClick={() => setReplacing(true)} className={buttonClass}>
              Replace token
            </button>
          )}
          {removing ? (
            <span className="flex items-center gap-2 text-sm">
              Remove this connection{app ? "" : " and its token"}? Links are kept.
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
          <InlineError error={remove.error} />
        </div>
      )}
    </li>
  );
}

/** The install's GitHub connections (ADR 0006): GitHub Apps and tokens. */
export function GitHubConnections() {
  const connections = useQuery(connectionsQuery);
  const [adding, setAdding] = useState<"app" | "token" | null>(null);
  const list = connections.data ?? [];
  return (
    <Section title="GitHub connections">
      <p className="text-sm text-muted-foreground">
        Ashlog reads pull requests and CI from GitHub through these. It writes only what you turn on
        below a connection.
      </p>
      <InlineError error={connections.error} />
      {connections.isSuccess && list.length === 0 && !adding && (
        <p className="text-sm text-muted-foreground">No GitHub connections yet.</p>
      )}
      {list.length > 0 && (
        <ul aria-label="GitHub connections" className="divide-y">
          {list.map((c) => (
            <ConnectionRow key={c.id} connection={c} />
          ))}
        </ul>
      )}
      {adding === "app" && <CreateAppForm onDone={() => setAdding(null)} />}
      {adding === "token" && <AddConnectionForm onDone={() => setAdding(null)} />}
      {adding === null && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setAdding("app")} className={primaryClass}>
            Create GitHub App
          </button>
          <button type="button" onClick={() => setAdding("token")} className={buttonClass}>
            Add token connection
          </button>
        </div>
      )}
    </Section>
  );
}
