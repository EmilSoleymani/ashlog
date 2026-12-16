import { ChevronDown, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils.ts";

export interface ChipOption<T> {
  value: T;
  label: string;
}

/**
 * One multi-select filter chip (docs/ui/issue-list.md decision 1): a button
 * that names what is picked, opening a list of checkboxes. Esc or a click
 * outside closes the list.
 */
export function FilterChip<T extends string | number>(props: {
  name: string;
  options: ChipOption<T>[];
  selected: T[];
  onChange: (selected: T[]) => void;
}) {
  const { name, options, selected, onChange } = props;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    // Esc closes the list only; the List view's own Esc (close the issue) sees it handled.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const labels = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
  // A value in the address that is no longer an option still counts as picked.
  const shown = labels.length ? labels.join(", ") : selected.join(", ");
  const toggle = (value: T) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);

  return (
    <div ref={root} className="relative">
      <div
        className={cn(
          "flex items-center rounded-full border text-sm",
          selected.length
            ? "border-primary/40 bg-primary/10 text-foreground"
            : "border-border text-muted-foreground",
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
          className="flex max-w-64 items-center gap-1 rounded-full py-1 pr-2 pl-3 hover:text-foreground"
        >
          <span className="truncate">
            {name}
            {selected.length ? `: ${shown}` : ""}
          </span>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
        </button>
        {selected.length > 0 && (
          <button
            type="button"
            aria-label={`Clear ${name} filter`}
            onClick={() => onChange([])}
            className="mr-1 rounded-full p-0.5 hover:bg-accent"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {open && (
        <fieldset
          id={listId}
          aria-label={`${name} filter`}
          className="absolute top-full left-0 z-20 mt-1 flex max-h-72 min-w-48 flex-col overflow-auto rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {options.length === 0 && <p className="px-2 py-1.5 text-muted-foreground">None yet</p>}
          {options.map((option) => {
            const checked = selected.includes(option.value);
            return (
              <label
                key={option.value}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-accent"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(option.value)}
                  className="size-4 shrink-0 accent-primary"
                />
                <span className="truncate">{option.label}</span>
              </label>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}
