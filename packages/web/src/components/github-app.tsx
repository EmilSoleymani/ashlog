import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, ok } from "@/lib/api.ts";
import {
  buttonClass,
  InlineError,
  inputClass,
  primaryClass,
  useSettingsWrite,
} from "./settings-ui.tsx";

// GitHub App connections made with the manifest flow (ADR 0006): the create
// form, an App's row in Settings, and the page GitHub sends the browser back to.

type Connection = InferResponseType<typeof api.github.connections.$get, 200>["connections"][number];
type Manifest = InferResponseType<(typeof api.github)["app-manifests"]["$post"], 201>;

/** Posts the manifest to GitHub the way GitHub asks: a form submit, so the browser goes there. */
function postToGitHub({ postUrl, manifest }: Manifest) {
  const form = document.createElement("form");
  form.method = "post";
  form.action = postUrl;
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = JSON.stringify(manifest);
  form.append(field);
  document.body.append(form);
  form.submit();
}

/** Picks the account and sends the browser to GitHub to create the App. */
export function CreateAppForm(props: { onDone: () => void }) {
  const [where, setWhere] = useState<"personal" | "organization">("personal");
  const [organization, setOrganization] = useState("");
  const start = useSettingsWrite(async () =>
    ok<Manifest>(
      await api.github["app-manifests"].$post({
        json: {
          origin: window.location.origin,
          ...(where === "organization" ? { organization } : {}),
        },
      }),
    ),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    start.mutate(undefined, { onSuccess: postToGitHub });
  };
  return (
    <form onSubmit={submit} aria-label="New GitHub App" className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        Recommended. GitHub makes a private, read-only App for Ashlog, then you install it on the
        repos you pick. You come back here after each step.
      </p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1">Create the App in</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="app-account"
            checked={where === "personal"}
            onChange={() => setWhere("personal")}
          />
          My personal account
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="app-account"
            checked={where === "organization"}
            onChange={() => setWhere("organization")}
          />
          An organization
        </label>
      </fieldset>
      {where === "organization" && (
        <label className="flex flex-col gap-1">
          Organization login
          <input
            required
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            placeholder="my-studio"
            className={inputClass}
          />
        </label>
      )}
      <InlineError error={start.error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={props.onDone} className={buttonClass}>
          Cancel
        </button>
        <button type="submit" disabled={start.isPending} className={primaryClass}>
          Continue on GitHub
        </button>
      </div>
    </form>
  );
}

/** An App connection's install link and Check install button. */
export function AppActions({ connection }: { connection: Connection }) {
  const check = useSettingsWrite(async () =>
    ok<Connection>(
      await api.github.connections[":id"]["check-install"].$post({
        param: { id: String(connection.id) },
      }),
    ),
  );
  if (!connection.app) return null;
  return (
    <>
      <a
        href={connection.app.installUrl}
        className={`${buttonClass} inline-flex items-center gap-1`}
      >
        {connection.app.installed ? "Change repos on GitHub" : "Install on GitHub"}
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
      <button
        type="button"
        disabled={check.isPending}
        onClick={() => check.mutate()}
        className={buttonClass}
      >
        {check.isPending ? "Checking..." : "Check install"}
      </button>
      <InlineError error={check.error} />
    </>
  );
}

/**
 * Where GitHub sends the browser back: with `code` and `state` after creating
 * the App (Ashlog trades them for the App), or with `installation_id` after an
 * install (Ashlog reads every App's install). Then on to Settings.
 */
export function GitHubAppReturn(props: { code?: string; state?: string; installed: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<Error | null>(null);
  const started = useRef(false);
  useEffect(() => {
    // Once only: the code and state work a single time.
    if (started.current) return;
    started.current = true;
    const run = async () => {
      if (props.code && props.state) {
        await ok(
          await api.github["app-manifests"][":state"].conversion.$post({
            param: { state: props.state },
            json: { code: props.code },
          }),
        );
      } else if (props.installed) {
        const { connections } = await ok<{ connections: Connection[] }>(
          await api.github.connections.$get(),
        );
        for (const c of connections.filter((c) => c.kind === "app")) {
          const param = { id: String(c.id) };
          await ok(await api.github.connections[":id"]["check-install"].$post({ param }));
        }
      }
      await queryClient.invalidateQueries();
      await navigate({ to: "/settings", replace: true });
    };
    run().catch((err: Error) => setError(err));
  }, [props.code, props.state, props.installed, queryClient, navigate]);
  return (
    <section className="mx-auto mt-24 flex max-w-md flex-col items-center gap-3 text-center">
      <h1 className="text-xl font-semibold">GitHub App</h1>
      {error ? (
        <>
          <p role="alert" className="flex gap-2 text-sm text-destructive">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            {error.message}
          </p>
          <Link to="/settings" className={buttonClass}>
            Back to Settings
          </Link>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Finishing with GitHub...</p>
      )}
    </section>
  );
}
