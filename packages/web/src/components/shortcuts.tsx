import { useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useDialog } from "@/lib/dialog.ts";
import type { Board } from "@/lib/queries.ts";
import { helpRows, isTyping, resolveKey } from "@/lib/shortcuts.ts";
import type { Stored } from "@/lib/stored.ts";
import { toggleTheme } from "@/lib/theme.ts";

/** What a shortcut asks a sidebar part to do; the part listens with useCommand. */
export type Command = "new-issue" | "board-switcher" | "help";

const handlers = new Map<Command, () => void>();
/** Asked before the part was on screen (the switcher in the rail): run when it mounts. */
const waiting = new Set<Command>();

export function runCommand(command: Command) {
  const handler = handlers.get(command);
  if (handler) handler();
  else waiting.add(command);
}

export function useCommand(command: Command, handler: () => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const run = () => latest.current();
    handlers.set(command, run);
    if (waiting.delete(command)) run();
    return () => {
      if (handlers.get(command) === run) handlers.delete(command);
    };
  }, [command]);
}

/**
 * The app-wide shortcuts. They stay quiet while typing in a field, with a
 * modifier held, or while a dialog is open (it has its own keys, and Esc).
 */
export function useShortcuts(props: {
  boards: Board[];
  current: Board | undefined;
  sidebar: Stored<"expanded" | "collapsed">;
}) {
  const navigate = useNavigate();
  const latest = useRef({ ...props, navigate });
  latest.current = { ...props, navigate };
  useEffect(() => {
    let sequenceSince: number | undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey)
        return;
      if (isTyping(event.target) || document.querySelector("dialog[open]")) return;
      const result = resolveKey(event.key, event.timeStamp, sequenceSince);
      sequenceSince = result.sequenceSince;
      const action = result.action;
      if (!action) return;
      event.preventDefault();
      const { boards, current, sidebar, navigate } = latest.current;
      switch (action.kind) {
        case "board": {
          const board = boards[action.index];
          if (board) void navigate({ to: "/b/$key/list", params: { key: board.key } });
          return;
        }
        case "view":
          if (current)
            void navigate({ to: `/b/$key/${action.view}`, params: { key: current.key } });
          return;
        case "page":
          void navigate({ to: `/${action.page}` });
          return;
        case "toggle-sidebar":
          sidebar.set(sidebar.get() === "collapsed" ? "expanded" : "collapsed");
          return;
        case "toggle-theme":
          toggleTheme();
          return;
        case "board-switcher":
          // The rail has no switcher: open the sidebar, and the switcher opens as it mounts.
          if (sidebar.get() === "collapsed") sidebar.set("expanded");
          runCommand("board-switcher");
          return;
        default:
          runCommand(action.kind);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function Key({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-w-6 items-center justify-center rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">
      {children}
    </kbd>
  );
}

/** The `?` dialog listing every shortcut. Esc or Close shuts it. */
export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  useCommand("help", () => setOpen(true));
  const { ref, close, dialogProps } = useDialog(() => setOpen(false));
  useEffect(() => {
    if (open) ref.current?.showModal();
  }, [open, ref]);
  if (!open) return null;
  return (
    <dialog
      {...dialogProps}
      aria-labelledby="shortcut-help-title"
      className="m-auto w-full max-w-sm rounded-lg border bg-popover p-0 text-popover-foreground shadow-lg backdrop:bg-black/40"
    >
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between">
          <h2 id="shortcut-help-title" className="text-base font-semibold">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
          {helpRows().map((row) => (
            <Fragment key={row.label}>
              <dt className="flex items-center gap-1">
                {row.keys.map((key, i) => (
                  <Fragment key={key}>
                    {i > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {row.keys[0] === "1" ? "to" : "then"}
                      </span>
                    )}
                    <Key>{key}</Key>
                  </Fragment>
                ))}
              </dt>
              <dd className="text-muted-foreground">{row.label}</dd>
            </Fragment>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          Shortcuts are off while you type in a field.
        </p>
      </div>
    </dialog>
  );
}
