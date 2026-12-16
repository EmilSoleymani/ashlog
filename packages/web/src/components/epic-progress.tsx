import type { IssueDetail } from "@/lib/queries.ts";
import { cn } from "@/lib/utils.ts";

type Progress = NonNullable<IssueDetail["epicProgress"]>;
type Category = keyof Progress["byCategory"];

// Done first, so the bar fills from the left as work finishes (docs/ui/epic-page.md).
const SEGMENTS: { category: Category; label: string; color: string }[] = [
  { category: "done", label: "Done", color: "bg-emerald-500" },
  { category: "in_review", label: "In review", color: "bg-violet-500" },
  { category: "in_progress", label: "In progress", color: "bg-sky-500" },
  { category: "todo", label: "Todo", color: "bg-slate-400 dark:bg-slate-500" },
  { category: "backlog", label: "Backlog", color: "bg-slate-200 dark:bg-slate-700" },
];

/**
 * Epic progress as the server counts it: direct children only, split by status
 * category, canceled ones left out with a note.
 */
export function EpicProgressBar({ progress }: { progress: Progress }) {
  const { done, total, canceled, byCategory } = progress;
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <section aria-label="Epic progress" className="flex flex-col gap-2">
      <p className="text-sm">
        <span className="font-semibold">{percent}% done</span>
        <span className="text-muted-foreground">
          {" "}
          · {done} of {total} {total === 1 ? "issue" : "issues"}
        </span>
      </p>
      <div
        role="progressbar"
        aria-label="Done"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="flex h-2.5 overflow-hidden rounded-full bg-secondary"
      >
        {SEGMENTS.map(({ category, color }) =>
          byCategory[category] ? (
            <span
              key={category}
              className={cn("h-full", color)}
              style={{ width: `${(byCategory[category] / total) * 100}%` }}
            />
          ) : null,
        )}
      </div>
      <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {SEGMENTS.map(({ category, label, color }) => (
          <li key={category} className="flex items-center gap-1.5">
            <span className={cn("size-2.5 rounded-sm", color)} aria-hidden />
            {label} <span className="text-muted-foreground">{byCategory[category]}</span>
          </li>
        ))}
      </ul>
      {canceled > 0 && (
        <p className="text-xs text-muted-foreground">
          {canceled} canceled {canceled === 1 ? "issue is" : "issues are"} left out.
        </p>
      )}
    </section>
  );
}
