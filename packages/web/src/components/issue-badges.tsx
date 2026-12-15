import { BookOpen, Bug, FlaskConical, Layers, type LucideIcon, SquareCheck } from "lucide-react";
import type { IssueDetail } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";

export type TicketType = IssueDetail["type"];

export const TYPES: Record<TicketType, { icon: LucideIcon; label: string; color: string }> = {
  epic: { icon: Layers, label: "Epic", color: "text-violet-500" },
  story: { icon: BookOpen, label: "Story", color: "text-emerald-500" },
  task: { icon: SquareCheck, label: "Task", color: "text-sky-500" },
  bug: { icon: Bug, label: "Bug", color: "text-red-500" },
  spike: { icon: FlaskConical, label: "Spike", color: "text-amber-500" },
};

/** A ticket type's icon, named for screen readers. */
export function TypeIcon({ type }: { type: TicketType }) {
  const { icon: Icon, label, color } = TYPES[type];
  return (
    <span title={label} className="flex shrink-0 items-center">
      <Icon className={cn("size-4", color)} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

const CATEGORY_STYLE: Record<IssueDetail["statusCategory"], string> = {
  backlog: "bg-secondary text-secondary-foreground",
  todo: "bg-secondary text-secondary-foreground",
  in_progress: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  in_review: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  done: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  canceled: "bg-secondary text-muted-foreground line-through",
};

/** A status (column name), coloured by its category. */
export function StatusPill(props: { status: string; category: IssueDetail["statusCategory"] }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap",
        CATEGORY_STYLE[props.category],
      )}
    >
      {props.status}
    </span>
  );
}
