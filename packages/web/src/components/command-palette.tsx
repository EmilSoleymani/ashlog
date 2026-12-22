import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { InferResponseType } from "hono/client";
import { Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { TypeIcon } from "@/components/issue-badges.tsx";
import { useSettled } from "@/components/issue-links.tsx";
import { runCommand } from "@/components/shortcuts.tsx";
import { api, ok } from "@/lib/api.ts";
import { useDialog } from "@/lib/dialog.ts";
import {
  boardOfIssue,
  fixedItems,
  moveActive,
  type PaletteItem,
  paletteItems,
  type Target,
} from "@/lib/palette.ts";
import type { Board } from "@/lib/queries.ts";
import { toggleTheme, useTheme } from "@/lib/theme.ts";
import { cn } from "@/lib/utils.ts";

type SearchPage = InferResponseType<typeof api.search.issues.$get, 200>;

/**
 * The command palette (#158): ⌘K or Ctrl K anywhere, or the sidebar's Search,
 * opens it. Arrow keys move, Enter picks, Esc closes.
 */
export function CommandPalette(props: {
  boards: Board[];
  current: Board | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        latest.current.onOpenChange(!latest.current.open);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  if (!props.open) return null;
  return (
    <PaletteDialog
      boards={props.boards}
      current={props.current}
      onClose={() => props.onOpenChange(false)}
    />
  );
}

function PaletteDialog(props: {
  boards: Board[];
  current: Board | undefined;
  onClose: () => void;
}) {
  const { ref, close, dialogProps } = useDialog(props.onClose);
  const navigate = useNavigate();
  const theme = useTheme();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const q = useSettled(text.trim());
  const found = useQuery({
    queryKey: ["search", "issues", q],
    queryFn: async () =>
      (await ok<SearchPage>(await api.search.issues.$get({ query: { q, limit: 8 } }))).issues,
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  });
  const issues = text.trim() && q ? (found.data ?? []) : [];
  const items = paletteItems(fixedItems(props.boards, props.current, theme), issues, text);
  const selected = items[Math.min(active, items.length - 1)];

  useEffect(() => {
    ref.current?.showModal();
  }, [ref]);
  // A new list starts at its first item, so a typed key's issue is the one Enter picks.
  const first = items[0]?.id;
  useEffect(() => {
    if (first !== undefined) setActive(0);
  }, [first]);

  // Arrow keys keep the selected item in sight as the list scrolls.
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId)
      document.getElementById(`palette-${selectedId}`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const run = (target: Target) => {
    close();
    switch (target.kind) {
      case "new-issue":
        return runCommand("new-issue");
      case "toggle-theme":
        return toggleTheme();
      case "page":
        return void navigate({ to: `/${target.page}` });
      case "board-page":
        return void navigate({ to: `/b/$key/${target.page}`, params: { key: target.board } });
      case "issue":
        return void navigate({
          to: "/b/$key/list",
          params: { key: boardOfIssue(target.key) },
          search: { issue: target.key },
        });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(moveActive(active, event.key === "ArrowDown" ? 1 : -1, items.length));
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      run(selected.target);
    }
  };

  const groups: { name: string; items: PaletteItem[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }
  const optionId = (item: PaletteItem) => `palette-${item.id}`;

  return (
    // The native dialog traps focus and closes on Esc, see useDialog.
    <dialog
      {...dialogProps}
      aria-label="Command palette"
      className="mx-auto mt-[15vh] w-full max-w-lg rounded-lg border bg-popover p-0 text-popover-foreground shadow-lg backdrop:bg-black/40"
    >
      <div className="flex items-center gap-2 border-b px-3">
        <Search className="size-4 text-muted-foreground" aria-hidden />
        <input
          role="combobox"
          aria-label="Search commands, pages, boards and issues"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={selected ? optionId(selected) : undefined}
          placeholder="Type a command, page, board or issue key…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          className="h-11 flex-1 bg-transparent text-sm outline-none"
          autoFocus
        />
      </div>
      <div
        id="palette-results"
        role="listbox"
        aria-label="Results"
        className="max-h-80 overflow-y-auto p-1"
      >
        {groups.map((group) => (
          // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role group
          <div key={group.name} role="group" aria-label={group.name}>
            <div className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
              {group.name}
            </div>
            {group.items.map((item) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: keys reach the options through the combobox
              <div
                key={item.id}
                id={optionId(item)}
                role="option"
                aria-selected={item === selected}
                tabIndex={-1}
                onMouseMove={() => setActive(items.indexOf(item))}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(item.target)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                  item === selected && "bg-accent text-accent-foreground",
                )}
              >
                {item.type && <TypeIcon type={item.type} />}
                {item.key && (
                  <span className="font-mono text-xs text-muted-foreground">{item.key}</span>
                )}
                <span className="flex-1 truncate">{item.label}</span>
              </div>
            ))}
          </div>
        ))}
        {items.length === 0 && (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">
            {found.isFetching ? "Searching…" : "No results."}
          </p>
        )}
      </div>
    </dialog>
  );
}
