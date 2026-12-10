import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { created, diff, recordActivity } from "./activity.ts";
import { type Actor, checkActor } from "./actors.ts";
import { type BoardRow, getBoardRow } from "./board-rows.ts";
import { type Database, transact } from "./db/index.ts";
import { issueLabels, issues, labels } from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { getIssue, type Issue, parse } from "./issues.ts";

const NAME_MAX = 50;

/** The named label colours. A new label without a colour gets one of these at random. */
export const LABEL_COLORS = {
  red: "#e03131",
  coral: "#ff6b6b",
  orange: "#f76707",
  amber: "#f59f00",
  yellow: "#fcc419",
  lime: "#82c91e",
  green: "#37b24d",
  emerald: "#0ca678",
  mint: "#38d9a9",
  teal: "#1098ad",
  cyan: "#22b8cf",
  sky: "#339af0",
  blue: "#1971c2",
  indigo: "#4c6ef5",
  violet: "#7950f2",
  purple: "#9c36b5",
  grape: "#cc5de8",
  magenta: "#d6336c",
  pink: "#f06595",
  brown: "#b35c1e",
} as const satisfies Record<string, string>;
export type LabelColorName = keyof typeof LABEL_COLORS;

const COLOR_NAMES = Object.keys(LABEL_COLORS) as LabelColorName[];

/** One of the named colours, picked with `random` (a number in [0, 1)). */
export function randomLabelColor(random: () => number = Math.random): string {
  const name = COLOR_NAMES[Math.floor(random() * COLOR_NAMES.length)] ?? "red";
  return LABEL_COLORS[name];
}

const name = z.string().trim().min(1).max(NAME_MAX);
/** A colour name from LABEL_COLORS (any case) or a hex code, with or without "#"; stored as #rrggbb. */
const color = z
  .string()
  .trim()
  .toLowerCase()
  .transform((c, ctx) => {
    if (Object.hasOwn(LABEL_COLORS, c)) return LABEL_COLORS[c as LabelColorName];
    const hex = /^#?([0-9a-f]{6})$/.exec(c);
    if (hex) return `#${hex[1]}`;
    ctx.addIssue({ code: "custom", message: "must be a colour name or a #rrggbb code" });
    return z.NEVER;
  });
const HINT = `Label names are 1-${NAME_MAX} characters; a colour is #rrggbb or one of ${COLOR_NAMES.join(", ")}.`;

export const LabelSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  color: z.string(),
  /** When the label was archived; archived labels cannot be newly attached. */
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Label = z.infer<typeof LabelSchema>;

export const CreateLabelSchema = z.object({ name, color: color.optional() });
export type CreateLabelInput = z.input<typeof CreateLabelSchema>;

export const UpdateLabelSchema = z.object({
  name: name.optional(),
  color: color.optional(),
  /** true archives the label, false restores it. */
  archived: z.boolean().optional(),
});
export type UpdateLabelInput = z.input<typeof UpdateLabelSchema>;

/** A label named on an issue: its name on the issue's board, or its id. */
export const LabelRefSchema = z.object({ label: z.union([z.string().min(1), z.number().int()]) });
export type LabelRefInput = z.input<typeof LabelRefSchema>;

const labelFields = {
  id: labels.id,
  name: labels.name,
  color: labels.color,
  archivedAt: labels.archivedAt,
  createdAt: labels.createdAt,
  updatedAt: labels.updatedAt,
};

export function listLabels(db: Database, boardKey: string): Label[] {
  const board = getBoardRow(db, boardKey);
  return db
    .select(labelFields)
    .from(labels)
    .where(eq(labels.boardId, board.id))
    .orderBy(asc(sql`lower(${labels.name})`))
    .all();
}

/** Finds a board's label by name, ignoring case. */
export function findLabel(db: Database, boardId: number, labelName: string) {
  return db
    .select(labelFields)
    .from(labels)
    .where(
      and(eq(labels.boardId, boardId), eq(sql`lower(${labels.name})`, labelName.toLowerCase())),
    )
    .get();
}

function checkNameFree(db: Database, board: BoardRow, labelName: string, except = 0): void {
  const taken = findLabel(db, board.id, labelName);
  if (taken && taken.id !== except) {
    throw new AshlogError(
      "label_name_taken",
      `Board ${board.key} already has a label "${taken.name}".`,
      "Label names are unique per board, ignoring case. Pick another name.",
    );
  }
}

function getLabel(db: Database, board: BoardRow, labelId: number): Label {
  const label = db
    .select(labelFields)
    .from(labels)
    .where(and(eq(labels.id, labelId), eq(labels.boardId, board.id)))
    .get();
  if (!label) {
    throw notFound(
      `Board ${board.key} has no label ${labelId}.`,
      `List its labels with GET /boards/${board.key}/labels.`,
    );
  }
  return label;
}

export function createLabel(
  db: Database,
  actor: Actor,
  boardKey: string,
  input: CreateLabelInput,
  now = new Date(),
  random: () => number = Math.random,
): Label {
  checkWrite(db, actor, { kind: "other", what: "create a label" });
  const board = getBoardRow(db, boardKey);
  const parsed = parse(CreateLabelSchema, input, HINT);
  const fields = { name: parsed.name, color: parsed.color ?? randomLabelColor(random) };
  const at = now.toISOString();
  return db.transaction(() => {
    checkNameFree(db, board, fields.name);
    const label = db
      .insert(labels)
      .values({ boardId: board.id, ...fields, createdAt: at, updatedAt: at })
      .returning(labelFields)
      .get();
    recordActivity(db, actor, {
      boardId: board.id,
      labelId: label.id,
      action: "label.created",
      changes: created(label, ["name", "color"]),
      at,
    });
    return label;
  });
}

/** Renames, recolours, archives or restores a label. */
export function updateLabel(
  db: Database,
  actor: Actor,
  boardKey: string,
  labelId: number,
  input: UpdateLabelInput,
  now = new Date(),
): Label {
  checkWrite(db, actor, { kind: "other", what: "change a label" });
  const board = getBoardRow(db, boardKey);
  const changes = parse(UpdateLabelSchema, input, HINT);
  return db.transaction(() => {
    const label = getLabel(db, board, labelId);
    const at = now.toISOString();
    const archivedAt =
      changes.archived === undefined || changes.archived === (label.archivedAt !== null)
        ? label.archivedAt
        : changes.archived
          ? at
          : null;
    const next = {
      name: changes.name ?? label.name,
      color: changes.color ?? label.color,
      archivedAt,
    };
    const changed = diff(label, { ...label, ...next }, ["name", "color", "archivedAt"]);
    if (Object.keys(changed).length === 0) return label;
    if (next.name !== label.name) checkNameFree(db, board, next.name, label.id);
    db.update(labels)
      .set({ ...next, updatedAt: at })
      .where(eq(labels.id, label.id))
      .run();
    recordActivity(db, actor, {
      boardId: board.id,
      labelId: label.id,
      action: "label.updated",
      changes: changed,
      at,
    });
    return { ...label, ...next, updatedAt: at };
  });
}

/** Resolves a label on the issue's board: by name first, then by id. */
function resolveLabel(db: Database, issue: Issue, ref: string | number): Label {
  const board = getBoardRow(db, issue.boardKey);
  const byName = typeof ref === "string" ? findLabel(db, board.id, ref.trim()) : undefined;
  if (byName) return byName;
  const id = typeof ref === "number" ? ref : /^[1-9][0-9]*$/.test(ref) ? Number(ref) : undefined;
  const row =
    id === undefined
      ? undefined
      : db.select({ boardId: labels.boardId }).from(labels).where(eq(labels.id, id)).get();
  if (id !== undefined && row && row.boardId !== board.id) {
    throw new AshlogError(
      "label_other_board",
      `Label ${id} belongs to another board, not ${board.key}.`,
      `An issue can only have its own board's labels. List them with GET /boards/${board.key}/labels.`,
    );
  }
  if (id !== undefined && row) return getLabel(db, board, id);
  throw notFound(
    `Board ${board.key} has no label ${JSON.stringify(ref)}.`,
    `Name a label by its name or id. List them with GET /boards/${board.key}/labels.`,
  );
}

function changeLabels(
  db: Database,
  actor: Actor,
  ref: string | number,
  labelRef: string | number,
  attach: boolean,
  now: Date,
): Issue {
  checkActor(actor);
  return transact(db, () => {
    const issue = getIssue(db, ref);
    checkWrite(db, actor, { kind: "issue", issue });
    const label = resolveLabel(db, issue, labelRef);
    const has = issue.labels.some((n) => n.toLowerCase() === label.name.toLowerCase());
    if (has === attach) return issue;
    if (attach && label.archivedAt !== null) {
      throw new AshlogError(
        "label_archived",
        `Label "${label.name}" is archived.`,
        "Archived labels stay on issues that have them but cannot be newly attached. Restore it first.",
      );
    }
    if (attach) {
      db.insert(issueLabels).values({ issueId: issue.id, labelId: label.id }).run();
    } else {
      db.delete(issueLabels)
        .where(and(eq(issueLabels.issueId, issue.id), eq(issueLabels.labelId, label.id)))
        .run();
    }
    const updatedAt = now.toISOString();
    db.update(issues)
      .set({ version: issue.version + 1, updatedAt })
      .where(eq(issues.id, issue.id))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, issue.boardKey).id,
      issueId: issue.id,
      labelId: label.id,
      action: attach ? "issue.labeled" : "issue.unlabeled",
      changes: { label: attach ? { from: null, to: label.name } : { from: label.name, to: null } },
      at: updatedAt,
    });
    return getIssue(db, issue.id);
  });
}

/** Attaches one of its board's labels to an issue. Attaching it again changes nothing. */
export function labelIssue(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: LabelRefInput,
  now = new Date(),
): Issue {
  const { label } = parse(LabelRefSchema, input, "Send { label } with a label name or id.");
  return changeLabels(db, actor, ref, label, true, now);
}

/** Detaches a label from an issue, archived or not. Detaching an absent label changes nothing. */
export function unlabelIssue(
  db: Database,
  actor: Actor,
  ref: string | number,
  label: string | number,
  now = new Date(),
): Issue {
  return changeLabels(db, actor, ref, label, false, now);
}

/** The label names of each issue, sorted, keyed by issue id. */
export function labelNamesByIssue(db: Database, issueIds: number[]): Map<number, string[]> {
  const byIssue = new Map<number, string[]>(issueIds.map((id) => [id, []]));
  if (issueIds.length === 0) return byIssue;
  const rows = db
    .select({ issueId: issueLabels.issueId, name: labels.name })
    .from(issueLabels)
    .innerJoin(labels, eq(issueLabels.labelId, labels.id))
    .where(inArray(issueLabels.issueId, issueIds))
    .orderBy(asc(sql`lower(${labels.name})`))
    .all();
  for (const { issueId, name } of rows) byIssue.get(issueId)?.push(name);
  return byIssue;
}

/** The ids of the issues that carry any of these labels, as a subquery for list filters. */
export function issuesWithLabels(db: Database, labelIds: number[]) {
  return db
    .select({ id: issueLabels.issueId })
    .from(issueLabels)
    .where(inArray(issueLabels.labelId, labelIds));
}
