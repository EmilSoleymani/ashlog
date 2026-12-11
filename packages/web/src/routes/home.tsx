import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { healthQuery } from "@/lib/queries.ts";
import { sessionQuery, signOut } from "@/lib/session.ts";

/** A placeholder until the app shell lands: shows that the API answers. */
export function Home() {
  const health = useQuery(healthQuery);
  const session = useQuery(sessionQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const out = useMutation({
    mutationFn: signOut,
    onSettled: () => {
      queryClient.clear();
      void navigate({ to: "/sign-in", search: {} });
    },
  });
  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-2 p-8">
      <h1 className="text-2xl font-semibold">Ashlog</h1>
      <p className="text-muted-foreground">The web UI is being built.</p>
      <p className="text-sm text-muted-foreground" data-testid="server-status">
        {health.isPending && "Checking the server…"}
        {health.isError && `Server unreachable: ${health.error.message}`}
        {health.data &&
          `Server ${health.data.status}, version ${health.data.version}, schema ${health.data.schemaVersion}`}
      </p>
      {session.data && (
        <p className="flex items-center gap-3 text-sm" data-testid="signed-in-as">
          <span>
            Signed in as <strong>{session.data.person}</strong>
            {session.data.readOnly && " (read-only)"}
          </span>
          <button
            type="button"
            onClick={() => out.mutate()}
            disabled={out.isPending}
            className="underline underline-offset-4"
          >
            Sign out
          </button>
        </p>
      )}
    </main>
  );
}
