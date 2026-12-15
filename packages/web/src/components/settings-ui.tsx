import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils.ts";

// Small pieces the Settings sections share.

export const inputClass =
  "rounded-md border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive";

export const buttonClass =
  "rounded-md border px-2.5 py-1.5 text-sm hover:bg-accent disabled:opacity-50 disabled:hover:bg-transparent";

export const primaryClass =
  "rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";

/** A server refusal, shown next to the control that caused it. */
export function InlineError({ error, id }: { error: Error | null; id?: string }) {
  if (!error) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {error.message}
    </p>
  );
}

export function Section(props: { title: string; children: ReactNode; className?: string }) {
  const id = `settings-${props.title.toLowerCase().replaceAll(" ", "-")}`;
  return (
    <section
      aria-labelledby={id}
      className={cn("flex flex-col gap-3 rounded-lg border p-4", props.className)}
    >
      <h2 id={id} className="text-base font-semibold">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/**
 * A write whose answer changes boards, columns or labels: every query is
 * refetched after it succeeds, so the sidebar and the board views follow.
 */
export function useSettingsWrite<A = void, T = unknown>(write: (arg: A) => Promise<T>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
