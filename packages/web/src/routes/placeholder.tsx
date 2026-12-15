import { Link } from "@tanstack/react-router";

/** A page that a later update fills in. */
export function Placeholder({ title }: { title: string }) {
  return (
    <section className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">This page arrives in a later update.</p>
    </section>
  );
}

/** The home page before any board exists. */
export function NoBoards() {
  return (
    <section className="mx-auto mt-24 flex max-w-md flex-col items-center gap-2 text-center">
      <h1 className="text-xl font-semibold">No boards yet</h1>
      <p className="text-sm text-muted-foreground">
        A board holds your issues, its columns and its epics.
      </p>
      <Link
        to="/settings"
        search={{ new: true }}
        className="mt-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
      >
        Create a board in Settings
      </Link>
    </section>
  );
}

/** A board key in the address that names no board. */
export function BoardNotFound({ boardKey }: { boardKey: string }) {
  return (
    <section className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold">No board {boardKey}</h1>
      <p className="text-sm text-muted-foreground">
        It may have been archived, or the address is mistyped. Pick a board from the sidebar.
      </p>
    </section>
  );
}
