import type { RowFilters, TicketType } from "./queries.ts";

export const TICKET_TYPES = [
  ["task", "Task"],
  ["story", "Story"],
  ["bug", "Bug"],
  ["spike", "Spike"],
  ["epic", "Epic"],
] as const satisfies readonly (readonly [TicketType, string])[];

const isType = (v: string): v is TicketType => TICKET_TYPES.some(([t]) => t === v);

/**
 * The List view's search params. The filters are comma-separated so a filtered
 * list reads well in the address bar: `?type=bug,task&status=4&epic=ASH-2`.
 */
export interface ListSearch {
  /** The issue open in the issue view. */
  issue?: string | undefined;
  /** Show it in the modal instead of the side panel. */
  modal?: boolean | undefined;
  type?: string | undefined;
  /** Column ids. */
  status?: string | undefined;
  /** Epic keys. */
  epic?: string | undefined;
}

/** The values of a comma-separated param; the router hands a lone number back as a number. */
function split(value: unknown): string[] {
  if (typeof value !== "string" && typeof value !== "number") return [];
  return [
    ...new Set(
      String(value)
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

const join = (values: (string | number)[]) => (values.length ? values.join(",") : undefined);

/** The filters a list address names, dropping values that cannot be one. */
export function filtersOf(search: ListSearch): RowFilters {
  return {
    type: split(search.type).filter(isType),
    status: split(search.status)
      .filter((v) => /^\d+$/.test(v))
      .map(Number),
    epic: split(search.epic).map((v) => v.toUpperCase()),
  };
}

/** The search params for these filters; an empty filter leaves its param out. */
export function filterSearch(filters: RowFilters): Pick<ListSearch, "type" | "status" | "epic"> {
  return { type: join(filters.type), status: join(filters.status), epic: join(filters.epic) };
}

/** Reads the List view's search params from the address, keeping only what is valid. */
export function validateListSearch(search: Record<string, unknown>): ListSearch {
  const out: ListSearch = {};
  if (typeof search.issue === "string") {
    out.issue = search.issue.toUpperCase();
    if (search.modal === true || search.modal === "true") out.modal = true;
  }
  const filters = filterSearch(filtersOf(search as ListSearch));
  for (const name of ["type", "status", "epic"] as const) {
    if (filters[name]) out[name] = filters[name];
  }
  return out;
}
