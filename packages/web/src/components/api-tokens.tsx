import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, Copy, KeyRound, TriangleAlert, X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ApiError, api, ok } from "@/lib/api.ts";
import { sessionQuery } from "@/lib/session.ts";
import { ago } from "@/lib/time.ts";
import {
  type CreatedToken,
  DEFAULT_EXPIRY,
  day,
  EXPIRY_CHOICES,
  type ExpiryChoice,
  expiryStatus,
  type Token,
  tokensQuery,
} from "@/lib/tokens.ts";
import { cn } from "@/lib/utils.ts";

const inputClass =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive";
const primaryButton =
  "rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
const dangerButton =
  "rounded-md bg-destructive px-3 py-2 text-sm font-medium text-white hover:bg-destructive/90 disabled:opacity-50";
const plainButton = "rounded-md px-3 py-2 text-sm hover:bg-accent";

/**
 * A native modal dialog: it traps focus, closes on Esc and calls onClose. It
 * opens on the field marked `data-autofocus`, else on its first button.
 */
function Modal(props: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = `dialog-${props.title.replace(/\W+/g, "-").toLowerCase()}`;
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClose={props.onClose}
      className="m-auto w-full max-w-md rounded-lg border bg-popover p-0 text-popover-foreground shadow-lg backdrop:bg-black/40"
    >
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between">
          <h2 id={id} className="text-base font-semibold">
            {props.title}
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
        {props.children}
      </div>
    </dialog>
  );
}

/** Closes the nearest open dialog, which fires its onClose. */
function closeDialog(el: HTMLElement) {
  el.closest("dialog")?.close();
}

/** The create form: name, kind, agent name or read-only, and a required expiry. */
function CreateForm(props: { onCreated: (token: CreatedToken) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"person" | "agent">("person");
  const [agent, setAgent] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [expiry, setExpiry] = useState<ExpiryChoice>(DEFAULT_EXPIRY);
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: async () => {
      const expiresInDays = EXPIRY_CHOICES.find((c) => c.value === expiry)?.days ?? null;
      const json =
        kind === "person"
          ? { kind, name, readOnly, expiresInDays }
          : { kind, name, agent: agent.trim(), expiresInDays };
      return ok<CreatedToken>(await api.tokens.$post({ json }));
    },
    onSuccess: (token) => {
      void queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey });
      props.onCreated(token);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input
          data-autofocus
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Claude on my laptop"
          className={inputClass}
        />
      </label>
      <fieldset className="flex flex-col gap-1 text-sm">
        <legend className="mb-1">Kind</legend>
        <div className="flex gap-4">
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="kind"
              checked={kind === "person"}
              onChange={() => setKind("person")}
            />
            Person token
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="kind"
              checked={kind === "agent"}
              onChange={() => setKind("agent")}
            />
            Agent token
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {kind === "person"
            ? "Acts as you, for example Claude in a chat working for you."
            : "Belongs to one agent; every call it makes must carry a run."}
        </p>
      </fieldset>
      {kind === "person" ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={readOnly}
            onChange={(e) => setReadOnly(e.target.checked)}
          />
          Read-only (refused on every write)
        </label>
      ) : (
        <label className="flex flex-col gap-1 text-sm">
          Agent name
          <input
            required
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
            placeholder="builder"
            pattern="[a-z0-9]([a-z0-9\-]{0,62}[a-z0-9])?"
            title="1-64 lowercase letters, digits and hyphens"
            className={inputClass}
          />
          <span className="text-xs text-muted-foreground">
            Lowercase letters, digits and hyphens. A new name adds the agent.
          </span>
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Expires
        <select
          required
          value={expiry}
          onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}
          className={inputClass}
        >
          {EXPIRY_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        {expiry === "never" && (
          <span role="alert" className="text-xs text-destructive">
            A token that never expires works until you revoke it, even if it leaks.
          </span>
        )}
      </label>
      {create.error && (
        <p role="alert" className="text-sm text-destructive">
          {create.error.message}
          {create.error instanceof ApiError && create.error.hint && (
            <span className="block text-xs text-muted-foreground">{create.error.hint}</span>
          )}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={(e) => closeDialog(e.currentTarget)} className={plainButton}>
          Cancel
        </button>
        <button type="submit" disabled={create.isPending} className={primaryButton}>
          Create token
        </button>
      </div>
    </form>
  );
}

/** The new secret, shown this once. Closing the dialog drops it for good. */
function ShowSecret({ token, onDone }: { token: CreatedToken; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard?.writeText(token.secret).catch(() => undefined);
    setCopied(true);
  };
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        <span className="font-medium">{token.name}</span> is ready. Copy it now.
      </p>
      <div className="flex gap-2">
        <input
          readOnly
          aria-label="New token"
          value={token.secret}
          onFocus={(e) => e.target.select()}
          className={cn(inputClass, "font-mono text-xs")}
        />
        <button
          type="button"
          onClick={copy}
          className="flex shrink-0 items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-accent"
        >
          {copied ? (
            <Check className="size-4" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p
        role="alert"
        className="flex gap-2 rounded-md bg-amber-100 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
      >
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        This is the only time the token is shown. Ashlog keeps only a hash of it, so it cannot show
        it again. If you lose it, revoke it and make a new one.
      </p>
      <div className="flex justify-end">
        <button type="button" onClick={onDone} className={primaryButton}>
          Done
        </button>
      </div>
    </div>
  );
}

/**
 * Create, then show the secret once. The secret lives only in this dialog's
 * state: Done unmounts it at once, and Esc or Close a moment later.
 */
function CreateDialog({ onClose }: { onClose: () => void }) {
  const [created, setCreated] = useState<CreatedToken>();
  return (
    <Modal title={created ? "Copy your new token" : "New API token"} onClose={onClose}>
      {created ? (
        <ShowSecret token={created} onDone={onClose} />
      ) : (
        <CreateForm onCreated={setCreated} />
      )}
    </Modal>
  );
}

/** Asks before revoking. Revoking this browser's own token signs it out. */
function RevokeDialog(props: { token: Token; current: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const revoke = useMutation({
    mutationFn: async () => {
      const res = await api.tokens[":id"].revoke.$post({ param: { id: String(props.token.id) } });
      if (!res.ok) await ok(res);
    },
    onSuccess: () => {
      if (props.current) {
        queryClient.clear();
        void navigate({ to: "/sign-in", search: {} });
        return;
      }
      void queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey });
      props.onClose();
    },
    // A stale list (another tab made or revoked a token) can offer a revoke the
    // server refuses; show its message and refresh the list behind the dialog.
    onError: () => void queryClient.invalidateQueries({ queryKey: tokensQuery.queryKey }),
  });
  return (
    <Modal title="Revoke token" onClose={props.onClose}>
      <p className="text-sm">
        Revoke <span className="font-medium">{props.token.name}</span>? Anything that uses it gets
        refused (401) on its next call. This cannot be undone.
      </p>
      {props.current && (
        <p role="alert" className="text-sm text-destructive">
          This browser is signed in with this token, so revoking it signs you out.
        </p>
      )}
      {revoke.error && (
        <p role="alert" className="text-sm text-destructive">
          {revoke.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={(e) => closeDialog(e.currentTarget)} className={plainButton}>
          Cancel
        </button>
        <button
          type="button"
          disabled={revoke.isPending}
          onClick={() => revoke.mutate()}
          className={dangerButton}
        >
          Revoke token
        </button>
      </div>
    </Modal>
  );
}

const TONES = {
  danger: "font-medium text-destructive",
  warn: "font-medium text-amber-700 dark:text-amber-400",
  normal: "",
} as const;

function TokenRow(props: {
  token: Token;
  current: boolean;
  canWrite: boolean;
  now: Date;
  onRevoke: () => void;
}) {
  const { token, now } = props;
  const expiry = expiryStatus(token, now);
  const lastId = useId();
  const muted = <span className="text-muted-foreground">Never</span>;
  return (
    <tr className="border-b last:border-0">
      <td className="py-2 pr-4">
        <span className="font-medium">{token.name}</span>
        {props.current && (
          <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
            This browser
          </span>
        )}
      </td>
      <td className="py-2 pr-4">
        {token.kind === "agent" ? (
          <>
            Agent <span className="font-mono text-xs text-muted-foreground">{token.agent}</span>
          </>
        ) : (
          "Person"
        )}
      </td>
      <td className="py-2 pr-4">
        {token.kind === "agent" ? (
          <span className="text-muted-foreground">-</span>
        ) : token.readOnly ? (
          "Read-only"
        ) : (
          "Read and write"
        )}
      </td>
      <td className="py-2 pr-4 whitespace-nowrap">
        <time dateTime={token.createdAt}>{day(token.createdAt)}</time>
      </td>
      <td className={cn("py-2 pr-4 whitespace-nowrap", TONES[expiry.tone])}>{expiry.label}</td>
      <td className="py-2 pr-4 whitespace-nowrap">
        {token.lastUsedAt ? (
          <time dateTime={token.lastUsedAt} title={token.lastUsedAt}>
            {ago(token.lastUsedAt, now)}
          </time>
        ) : (
          muted
        )}
      </td>
      <td className="py-2 text-right">
        {props.canWrite && (
          <>
            <button
              type="button"
              onClick={props.onRevoke}
              disabled={token.lastPersonToken}
              aria-label={`Revoke ${token.name}`}
              aria-describedby={token.lastPersonToken ? lastId : undefined}
              className="rounded-md px-2 py-1 text-sm text-destructive hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
            >
              Revoke
            </button>
            {token.lastPersonToken && (
              <p id={lastId} className="ml-auto max-w-48 text-xs text-muted-foreground">
                Your last full-access person token. Make another before revoking this one.
              </p>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

/** The API tokens section of Settings: list, create (secret shown once) and revoke. */
export function ApiTokens() {
  const tokens = useQuery(tokensQuery);
  const session = useQuery(sessionQuery);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<Token>();
  const canWrite = session.data ? !session.data.readOnly : false;
  const now = new Date();
  const list = tokens.data ?? [];
  return (
    <section aria-labelledby="api-tokens" className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h2 id="api-tokens" className="flex items-center gap-2 text-base font-semibold">
            <KeyRound className="size-4" aria-hidden />
            API tokens
          </h2>
          <p className="text-sm text-muted-foreground">
            What the HTTP API, MCP and the CLI sign in with. Each is shown once when made.
          </p>
        </div>
        {canWrite && (
          <button type="button" onClick={() => setCreating(true)} className={primaryButton}>
            New token
          </button>
        )}
      </header>
      {session.data?.readOnly && (
        <p className="text-sm text-muted-foreground">
          This browser is signed in with a read-only token, so it can list tokens but not make or
          revoke them.
        </p>
      )}
      {tokens.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the tokens: {tokens.error.message}
        </p>
      )}
      {tokens.data && list.length === 0 && (
        <p className="text-sm text-muted-foreground">No tokens yet.</p>
      )}
      {list.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-4 font-medium">Name</th>
                <th className="py-2 pr-4 font-medium">Kind</th>
                <th className="py-2 pr-4 font-medium">Access</th>
                <th className="py-2 pr-4 font-medium">Created</th>
                <th className="py-2 pr-4 font-medium">Expires</th>
                <th className="py-2 pr-4 font-medium">Last used</th>
                <th className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <TokenRow
                  key={t.id}
                  token={t}
                  current={t.id === session.data?.tokenId}
                  canWrite={canWrite}
                  now={now}
                  onRevoke={() => setRevoking(t)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      {revoking && (
        <RevokeDialog
          token={revoking}
          current={revoking.id === session.data?.tokenId}
          onClose={() => setRevoking(undefined)}
        />
      )}
    </section>
  );
}
