import type { InferResponseType } from "hono/client";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { api, ok } from "@/lib/api.ts";
import { InlineError, useSettingsWrite } from "./settings-ui.tsx";

type Connection = InferResponseType<typeof api.github.connections.$get, 200>["connections"][number];
type Feature = keyof Connection["writeBack"];

const FEATURES: { value: Feature; label: string }[] = [
  { value: "comments", label: "Comment on linked pull requests with a link to the issue" },
  { value: "statuses", label: 'Set an "Ashlog: ASH-42" commit status on linked pull requests' },
];
const NEEDS = {
  app:
    "A new App can only read. Turning one of these on needs its Pull requests or Commit " +
    "statuses permission set to Read and write, which GitHub asks you to approve.",
  token:
    "The token needs write access to pull requests or commit statuses. Turn one of these on, " +
    "then replace a read-only token with one that has it.",
};

function GitHubLink({ href, children }: { href: string | null | undefined; children: string }) {
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 underline underline-offset-2"
    >
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}

/** A connection's write-back toggles (ADR 0006), and what GitHub still needs for them. */
export function WriteBack({ connection }: { connection: Connection }) {
  const { app, writeBack } = connection;
  const toggle = useSettingsWrite(async (change: Partial<Record<Feature, boolean>>) =>
    ok<Connection>(
      await api.github.connections[":id"]["write-back"].$patch({
        param: { id: String(connection.id) },
        json: change,
      }),
    ),
  );
  const problems = FEATURES.flatMap(({ value }) => writeBack[value].problem ?? []);
  return (
    <fieldset className="flex flex-col gap-1.5 text-sm">
      <legend className="mb-1 font-medium">Write to GitHub</legend>
      {FEATURES.map(({ value, label }) => (
        <label key={value} className="flex items-center gap-2">
          <input
            type="checkbox"
            className="accent-primary"
            // Shown at once; the saved value comes back when the server refuses.
            checked={
              (toggle.isPending ? toggle.variables[value] : undefined) ?? writeBack[value].enabled
            }
            disabled={toggle.isPending}
            onChange={(e) => toggle.mutate({ [value]: e.target.checked })}
          />
          {label}
        </label>
      ))}
      <p className="text-xs text-muted-foreground">{app ? NEEDS.app : NEEDS.token}</p>
      <InlineError error={toggle.error} />
      {problems.length > 0 && (
        <div role="alert" className="flex gap-2 text-sm text-amber-900 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="flex flex-col gap-1">
            {problems.map((problem) => (
              <p key={problem}>{problem}</p>
            ))}
            {app && (
              <p className="flex flex-wrap gap-x-4">
                <GitHubLink href={app.permissionsUrl}>Change permissions on GitHub</GitHubLink>
                <GitHubLink href={app.installationUrl}>Approve on GitHub</GitHubLink>
              </p>
            )}
          </div>
        </div>
      )}
    </fieldset>
  );
}
