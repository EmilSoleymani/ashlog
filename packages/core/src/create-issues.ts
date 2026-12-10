import { z } from "zod";
import { type Actor, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { AshlogError } from "./errors.ts";
import {
  CreateIssueSchema,
  getIssue,
  ISSUE_KEY,
  type Issue,
  insertIssue,
  parse,
} from "./issues.ts";
import { insertBlocker } from "./links.ts";

// create_issues (ADR 0010): 1 to 50 issues in one all-or-nothing call. Items
// carry temporary refs so that items in the same call can be each other's
// parent or blocker. Every item goes through the same rules as one createIssue
// and one addBlocker, held-issue limit included; the first failure rolls the
// whole call back and names the item.

export const CREATE_ISSUES_MAX = 50;

/** A name for an item, used only within the call; it never looks like an issue key or id. */
const TempRef = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((r) => !ISSUE_KEY.test(r) && !/^[0-9]+$/.test(r), {
    message: "A temporary ref must not look like an issue key or id",
  });

/** An item's temporary ref in this call, or an existing issue's key or id. */
const ItemOrIssueRef = z.union([z.string().trim().min(1), z.number().int()]);

export const CreateIssuesItemSchema = CreateIssueSchema.extend({
  /** A temporary ref other items in the call can name as their parent or blocker. */
  ref: TempRef.optional(),
  /** The parent: another item's ref, or an existing issue's key or id. */
  parent: ItemOrIssueRef.optional(),
  /** What it is blocked by: other items' refs, or existing issues' keys or ids, on any board. */
  blockedBy: z.array(ItemOrIssueRef).max(CREATE_ISSUES_MAX).optional(),
});
export type CreateIssuesItem = z.input<typeof CreateIssuesItemSchema>;

export const CreateIssuesSchema = z.object({
  issues: z.array(CreateIssuesItemSchema).min(1).max(CREATE_ISSUES_MAX),
});
export type CreateIssuesInput = z.input<typeof CreateIssuesSchema>;

export const CreateIssuesResultSchema = z.object({
  /** One entry per item, in the order sent. */
  created: z.array(
    z.object({
      /** The item's temporary ref; null when it had none. */
      ref: z.string().nullable(),
      key: z.string(),
    }),
  ),
});
export type CreateIssuesResult = z.infer<typeof CreateIssuesResultSchema>;

const HINT =
  `Send { issues: [...] } with 1-${CREATE_ISSUES_MAX} items, each { type, title, description?, ` +
  "ref?, parent?, blockedBy? }; a ref must not look like an issue key or id.";

/** How an error names an item: its index, as in the request body, and its ref. */
const label = (index: number, ref: string | undefined) =>
  `issues[${index}]${ref === undefined ? "" : ` (ref "${ref}")`}`;

/** Runs `fn`, prefixing any domain error with the item it came from. */
function forItem<T>(index: number, ref: string | undefined, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (!(err instanceof AshlogError)) throw err;
    throw new AshlogError(err.code, `${label(index, ref)}: ${err.message}`, err.hint, err.current);
  }
}

/** The items in an order that creates every parent before its children. */
function creationOrder(
  items: { ref?: string | undefined }[],
  parentIndex: (i: number) => number | undefined,
) {
  const order: number[] = [];
  const state = new Map<number, "visiting" | "done">();
  const visit = (i: number, from: number) => {
    if (state.get(i) === "done") return;
    if (state.get(i) === "visiting") {
      throw new AshlogError(
        "parent_cycle",
        `${label(from, items[from]?.ref)}: its parent refs form a loop, so it would be its own ancestor.`,
        "Make one item in that loop sit under an existing issue, or at the top level.",
      );
    }
    state.set(i, "visiting");
    const parent = parentIndex(i);
    if (parent !== undefined) visit(parent, i);
    state.set(i, "done");
    order.push(i);
  };
  for (let i = 0; i < items.length; i++) visit(i, i);
  return order;
}

/**
 * Creates 1 to 50 issues on a board in one transaction. Each item may name
 * another item's temporary ref, or an existing issue, as its parent or blocker.
 * Any invalid item fails the whole call with an error naming it, and nothing
 * is written. Returns each item's key next to its ref, in the order sent.
 */
export function createIssues(
  db: Database,
  actor: Actor,
  boardKey: string,
  input: CreateIssuesInput,
  now = new Date(),
): CreateIssuesResult {
  checkActor(actor);
  const board = getBoardRow(db, boardKey);
  const { issues: items } = parse(CreateIssuesSchema, input, HINT);
  const byRef = new Map<string, number>();
  items.forEach((item, i) => {
    if (item.ref === undefined) return;
    if (byRef.has(item.ref)) {
      throw new AshlogError(
        "validation_failed",
        `${label(i, item.ref)}: ref "${item.ref}" is already used by issues[${byRef.get(item.ref)}].`,
        "Give every item its own ref.",
      );
    }
    byRef.set(item.ref, i);
  });
  const itemIndex = (ref: string | number | undefined) =>
    typeof ref === "string" ? byRef.get(ref) : undefined;
  const at = now.toISOString();
  const ids = db.transaction(() => {
    const ids: number[] = [];
    const order = creationOrder(items, (i) => itemIndex(items[i]?.parent));
    for (const i of order) {
      const item = items[i] as (typeof items)[number];
      forItem(i, item.ref, () => {
        const parentItem = itemIndex(item.parent);
        let parent: Issue | null = null;
        if (parentItem !== undefined) parent = getIssue(db, ids[parentItem] as number);
        else if (item.parent !== undefined) parent = getIssue(db, item.parent);
        ids[i] = insertIssue(db, actor, board, item, parent, at);
      });
    }
    items.forEach((item, i) => {
      forItem(i, item.ref, () => {
        for (const ref of item.blockedBy ?? []) {
          const blockerItem = itemIndex(ref);
          const blocker = getIssue(
            db,
            blockerItem === undefined ? ref : (ids[blockerItem] as number),
          );
          insertBlocker(db, actor, getIssue(db, ids[i] as number), blocker, now);
        }
      });
    });
    return ids;
  });
  return {
    created: items.map((item, i) => ({
      ref: item.ref ?? null,
      key: getIssue(db, ids[i] as number).key,
    })),
  };
}
