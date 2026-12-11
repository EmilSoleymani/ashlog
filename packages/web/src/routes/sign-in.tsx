import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { ApiError } from "@/lib/api.ts";
import { safeRedirect, sessionQuery, signIn } from "@/lib/session.ts";

function message(err: unknown): string {
  if (!(err instanceof ApiError)) return "Could not reach the server. Is it running?";
  if (err.code === "person_only") return "Agent tokens cannot sign in. Use a person token.";
  if (err.code === "rate_limited") return `Too many tries. ${err.hint}`;
  if (err.status === 401) return "That setup code or token is wrong, used, expired or revoked.";
  return err.message;
}

/** Trades the setup code (fresh install) or a person token for the session cookie. */
export function SignIn({ redirect }: { redirect?: string | undefined }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState("");
  const fieldId = useId();
  const helpId = useId();
  const mutation = useMutation({
    mutationFn: signIn,
    onSuccess: async (session) => {
      queryClient.clear();
      queryClient.setQueryData(sessionQuery.queryKey, session);
      router.history.push(safeRedirect(redirect));
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (secret.trim()) mutation.mutate(secret);
  };
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <form
        onSubmit={submit}
        className="flex w-full max-w-sm flex-col gap-4 rounded-lg border bg-card p-6 text-card-foreground shadow-sm"
        aria-labelledby="sign-in-title"
      >
        <div className="flex items-center gap-3">
          <img src="/favicon.ico" alt="" className="size-8 [image-rendering:pixelated]" />
          <h1 id="sign-in-title" className="text-xl font-semibold">
            Sign in to Ashlog
          </h1>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fieldId} className="text-sm font-medium">
            Setup code or person token
          </label>
          <input
            id={fieldId}
            name="secret"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            aria-describedby={helpId}
            aria-invalid={mutation.isError || undefined}
            className="h-9 rounded-md border border-input bg-transparent px-3 font-mono text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive"
          />
          <p id={helpId} className="text-xs text-muted-foreground">
            On a fresh install, paste the setup code the server printed when it started. Otherwise
            paste a person token (it starts with <code>ashlog_</code>).
          </p>
        </div>
        {mutation.isError && (
          <p role="alert" className="text-sm text-destructive">
            {message(mutation.error)}
          </p>
        )}
        <button
          type="submit"
          disabled={mutation.isPending}
          className="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50"
        >
          {mutation.isPending ? "Signing in…" : "Sign in"}
        </button>
        <p className="text-xs text-muted-foreground">
          Signing in sets a cookie that page scripts cannot read. It ends when you sign out, after
          30 days, or when its token is revoked or expires.
        </p>
      </form>
    </main>
  );
}
