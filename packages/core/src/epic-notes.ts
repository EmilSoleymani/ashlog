import { and, asc, desc, eq, inArray, lt, type SQL } from "drizzle-orm";
import { z } from "zod";
import { type Changes, parseCursor, recordActivity } from "./activity.ts";
import { type Actor, ActorSchema, checkActor } from "./actors.ts";
import { getBoardRow } from "./board-rows.ts";
import type { Database } from "./db/index.ts";
import { boards, EPIC_NOTE_KINDS, epicNoteIssues, epicNotes, issues, runs } from "./db/schema.ts";
import { AshlogError, notFound } from "./errors.ts";
import { checkWrite } from "./held-issue.ts";
import { getIssue, type Issue, parse } from "./issues.ts";

export { EPIC_NOTE_KINDS };
export type EpicNoteKind = (typeof EPIC_NOTE_KINDS)[number];

/** Epic note pages hold this many notes, newest first. */
export const EPIC_NOTE_PAGE_SIZE = 25;

/** The most words an Update may hold (CONTEXT.md: Update). */
export const UPDATE_WORD_LIMIT = 250;

export const DECISION_STATES = ["proposed", "decided", "superseded"] as const;
export const RISK_STATES = ["open", "mitigated", "accepted", "closed"] as const;
export const RISK_LEVELS = ["low", "medium", "high"] as const;
export const UPDATE_HEALTH = ["on_track", "at_risk", "off_track"] as const;

const TEXT_MAX = 65_536;
const HINT =
  "Decisions take title, what, why, optional alternatives and a state (proposed, decided, superseded); " +
  "risks take title, what, likelihood and impact (low, medium, high), mitigation and a state " +
  "(open, mitigated, accepted, closed); learnings take title and body; updates take body and health " +
  "(on_track, at_risk, off_track).";

const title = z
  .string()
  .max(200)
  .refine((t) => t.trim().length > 0, "must not be empty");
const text = z
  .string()
  .max(TEXT_MAX)
  .refine((t) => t.trim().length > 0, "must not be empty");

// Each kind's own fields, as stored in the `fields` column.
const KIND_FIELDS = {
  decision: z.object({
    title,
    what: text,
    why: text,
    alternatives: z.string().max(TEXT_MAX).nullable().default(null),
    state: z.enum(DECISION_STATES).default("proposed"),
  }),
  risk: z.object({
    title,
    what: text,
    likelihood: z.enum(RISK_LEVELS),
    impact: z.enum(RISK_LEVELS),
    mitigation: z.string().max(TEXT_MAX).default(""),
    state: z.enum(RISK_STATES).default("open"),
  }),
  learning: z.object({ title, body: text }),
  update: z.object({ body: text, health: z.enum(UPDATE_HEALTH) }),
} as const;

const relatedIssues = z.array(z.string().min(1)).max(100).default([]);
const common = {
  id: z.number().int(),
  /** The key of the epic it is on. */
  epicKey: z.string(),
  /** Keys of the issues it lists as related, on any board. */
  relatedIssues: z.array(z.string()),
  actor: ActorSchema,
  /** The harness of the agent run that wrote it, or null for a person. */
  harness: z.string().nullable(),
  /** The session link of the agent run that wrote it, or null for a person. */
  sessionLink: z.string().nullable(),
  createdAt: z.string(),
  /** When it was last edited, or null if never. */
  editedAt: z.string().nullable(),
};

export const EpicNoteSchema = z.discriminatedUnion("kind", [
  KIND_FIELDS.decision.extend({ kind: z.literal("decision"), ...common }),
  KIND_FIELDS.risk.extend({ kind: z.literal("risk"), ...common }),
  KIND_FIELDS.learning.extend({ kind: z.literal("learning"), ...common }),
  KIND_FIELDS.update.extend({ kind: z.literal("update"), ...common }),
]);
export type EpicNote = z.infer<typeof EpicNoteSchema>;

export const EpicNotePageSchema = z.object({
  notes: z.array(EpicNoteSchema),
  nextCursor: z.string().nullable(),
});
export type EpicNotePage = z.infer<typeof EpicNotePageSchema>;

export const AddEpicNoteSchema = z.discriminatedUnion("kind", [
  KIND_FIELDS.decision.extend({ kind: z.literal("decision"), relatedIssues }),
  KIND_FIELDS.risk.extend({ kind: z.literal("risk"), relatedIssues }),
  KIND_FIELDS.learning.extend({ kind: z.literal("learning"), relatedIssues }),
  KIND_FIELDS.update.extend({ kind: z.literal("update"), relatedIssues }),
]);
export type AddEpicNoteInput = z.input<typeof AddEpicNoteSchema>;

/** Any of the kinds' fields; each given field must belong to the note's kind. */
export const EditEpicNoteSchema = z
  .object({
    title: z.string(),
    what: z.string(),
    why: z.string(),
    alternatives: z.string().nullable(),
    state: z.string(),
    likelihood: z.string(),
    impact: z.string(),
    mitigation: z.string(),
    body: z.string(),
    health: z.string(),
    relatedIssues: z.array(z.string().min(1)).max(100),
  })
  .partial()
  .strict();
export type EditEpicNoteInput = z.input<typeof EditEpicNoteSchema>;

export const ListEpicNotesSchema = z.object({
  kind: z.enum(EPIC_NOTE_KINDS).optional(),
  cursor: z.string().optional(),
});
export type ListEpicNotesInput = z.input<typeof ListEpicNotesSchema>;

type NoteRow = typeof epicNotes.$inferSelect;
type Fields = Record<string, unknown>;

/** Counts words as runs of non-whitespace. */
export function countWords(body: string): number {
  return body.split(/\s+/).filter((w) => w.length > 0).length;
}

function checkFields(kind: EpicNoteKind, input: unknown): Fields {
  const schema: z.ZodType<Fields, unknown> = KIND_FIELDS[kind];
  const fields = parse(schema, input, HINT);
  if (kind === "update") {
    const words = countWords(String(fields.body));
    if (words > UPDATE_WORD_LIMIT) {
      throw new AshlogError(
        "update_too_long",
        `This Update has ${words} words; an Update holds at most ${UPDATE_WORD_LIMIT}.`,
        `Cut ${words - UPDATE_WORD_LIMIT === 1 ? "1 word" : `${words - UPDATE_WORD_LIMIT} words`}, or move detail into a Learning or a comment.`,
      );
    }
  }
  return fields;
}

function getEpic(db: Database, ref: string | number): Issue {
  const issue = getIssue(db, ref);
  if (issue.type !== "epic") {
    throw new AshlogError(
      "not_an_epic",
      `${issue.key} is a ${issue.type}, and only epics have epic notes.`,
      "Add Decisions, Risks, Learnings and Updates to the issue's epic, or comment on it instead.",
    );
  }
  return issue;
}

/** Resolves related issue refs to ids, dropping repeats, in the order given. */
function resolveRelated(db: Database, refs: readonly string[]): number[] {
  return [...new Set(refs.map((r) => getIssue(db, r).id))];
}

function relatedKeys(db: Database, noteIds: number[]): Map<number, string[]> {
  const keys = new Map<number, string[]>();
  if (noteIds.length === 0) return keys;
  const rows = db
    .select({ noteId: epicNoteIssues.noteId, board: boards.key, number: issues.number })
    .from(epicNoteIssues)
    .innerJoin(issues, eq(epicNoteIssues.issueId, issues.id))
    .innerJoin(boards, eq(issues.boardId, boards.id))
    .where(inArray(epicNoteIssues.noteId, noteIds))
    .orderBy(asc(boards.key), asc(issues.number))
    .all();
  for (const r of rows)
    keys.set(r.noteId, [...(keys.get(r.noteId) ?? []), `${r.board}-${r.number}`]);
  return keys;
}

type RunSource = { harness: string; sessionLink: string };

/** The harness and session link of each run that wrote one of these notes. */
function runSources(db: Database, rows: readonly NoteRow[]): Map<number, RunSource> {
  const ids = [...new Set(rows.flatMap((r) => (r.runId === null ? [] : [r.runId])))];
  if (ids.length === 0) return new Map();
  return new Map(
    db
      .select({ id: runs.id, harness: runs.harness, sessionLink: runs.sessionLink })
      .from(runs)
      .where(inArray(runs.id, ids))
      .all()
      .map(({ id, ...source }) => [id, source]),
  );
}

function toNote(
  db: Database,
  epic: Issue,
  row: NoteRow,
  related: string[],
  sources = runSources(db, [row]),
): EpicNote {
  const source = row.runId === null ? undefined : sources.get(row.runId);
  return EpicNoteSchema.parse({
    ...JSON.parse(row.fields),
    kind: row.kind,
    id: row.id,
    epicKey: epic.key,
    relatedIssues: related,
    actor: { kind: row.actorKind, id: row.actorId },
    harness: source?.harness ?? null,
    sessionLink: source?.sessionLink ?? null,
    createdAt: row.createdAt,
    editedAt: row.editedAt,
  });
}

function setRelated(db: Database, noteId: number, issueIds: number[]): void {
  db.delete(epicNoteIssues).where(eq(epicNoteIssues.noteId, noteId)).run();
  if (issueIds.length > 0) {
    db.insert(epicNoteIssues)
      .values(issueIds.map((issueId) => ({ noteId, issueId })))
      .run();
  }
}

/** An epic's notes, newest first, optionally of one kind, a page at a time. */
export function listEpicNotes(
  db: Database,
  ref: string | number,
  input: ListEpicNotesInput = {},
): EpicNotePage {
  const epic = getEpic(db, ref);
  const { kind, cursor } = parse(
    ListEpicNotesSchema,
    input,
    `Kinds are ${EPIC_NOTE_KINDS.join(", ")}.`,
  );
  const before = parseCursor(cursor, "epic note", "the newest notes");
  const where: SQL[] = [eq(epicNotes.issueId, epic.id)];
  if (kind) where.push(eq(epicNotes.kind, kind));
  if (before !== undefined) where.push(lt(epicNotes.id, before));
  const rows = db
    .select()
    .from(epicNotes)
    .where(and(...where))
    .orderBy(desc(epicNotes.id))
    .limit(EPIC_NOTE_PAGE_SIZE + 1)
    .all();
  const kept = rows.slice(0, EPIC_NOTE_PAGE_SIZE);
  const related = relatedKeys(
    db,
    kept.map((r) => r.id),
  );
  const sources = runSources(db, kept);
  const last = kept.at(-1);
  return {
    notes: kept.map((r) => toNote(db, epic, r, related.get(r.id) ?? [], sources)),
    nextCursor: rows.length > EPIC_NOTE_PAGE_SIZE && last ? String(last.id) : null,
  };
}

/** Adds a Decision, Risk, Learning or Update to an epic, recording activity. */
export function addEpicNote(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: AddEpicNoteInput,
  now = new Date(),
): EpicNote {
  checkActor(actor);
  const { kind, relatedIssues: refs, ...rest } = parse(AddEpicNoteSchema, input, HINT);
  const fields = checkFields(kind, rest);
  const at = now.toISOString();
  return db.transaction(() => {
    const epic = getEpic(db, ref);
    checkWrite(db, actor, { kind: "epic_note", epic });
    return insertEpicNote(db, actor, epic, kind, fields, resolveRelated(db, refs), at);
  });
}

/**
 * Writes a checked epic note and its activity on an epic; call it inside the
 * write's transaction. Answers recorded as Decisions come through here too.
 */
export function insertEpicNote(
  db: Database,
  actor: Actor,
  epic: Issue,
  kind: EpicNoteKind,
  fields: Fields,
  relatedIds: number[],
  at: string,
): EpicNote {
  const row = db
    .insert(epicNotes)
    .values({
      issueId: epic.id,
      kind,
      fields: JSON.stringify(fields),
      actorKind: actor.kind,
      actorId: actor.id,
      runId: actor.kind === "agent" ? (actor.runId ?? null) : null,
      createdAt: at,
    })
    .returning()
    .get();
  setRelated(db, row.id, relatedIds);
  const note = toNote(db, epic, row, relatedKeys(db, [row.id]).get(row.id) ?? []);
  const changes: Changes = { kind: { from: null, to: kind } };
  for (const [field, value] of Object.entries(fields)) changes[field] = { from: null, to: value };
  if (note.relatedIssues.length > 0) {
    changes.relatedIssues = { from: null, to: note.relatedIssues };
  }
  recordActivity(db, actor, {
    boardId: getBoardRow(db, epic.boardKey).id,
    issueId: epic.id,
    noteId: row.id,
    action: "epic_note.added",
    changes,
    at,
  });
  return note;
}

/** Changes some of an epic note's fields or related issues. Its kind never changes. */
export function editEpicNote(
  db: Database,
  actor: Actor,
  ref: string | number,
  noteId: number,
  input: EditEpicNoteInput,
  now = new Date(),
): EpicNote {
  checkActor(actor);
  const { relatedIssues: refs, ...given } = parse(EditEpicNoteSchema, input, HINT);
  return db.transaction(() => {
    const epic = getEpic(db, ref);
    checkWrite(db, actor, { kind: "epic_note", epic });
    const row = db
      .select()
      .from(epicNotes)
      .where(and(eq(epicNotes.id, noteId), eq(epicNotes.issueId, epic.id)))
      .get();
    if (!row) {
      throw notFound(
        `Epic ${epic.key} has no note ${noteId}.`,
        `List its notes with GET /issues/${epic.key}/notes.`,
      );
    }
    const allowed = Object.keys(KIND_FIELDS[row.kind].shape);
    const stray = Object.keys(given).find((f) => !allowed.includes(f));
    if (stray) {
      throw new AshlogError(
        "validation_failed",
        `Invalid request at ${stray}: a ${row.kind} has no ${stray}.`,
        `A ${row.kind} has ${allowed.join(", ")}.`,
      );
    }
    const before: Fields = JSON.parse(row.fields);
    const after = checkFields(row.kind, { ...before, ...given });
    const changes: Changes = {};
    for (const f of allowed) {
      if (before[f] !== after[f]) changes[f] = { from: before[f] ?? null, to: after[f] };
    }
    const oldRelated = relatedKeys(db, [row.id]).get(row.id) ?? [];
    let newRelated = oldRelated;
    if (refs !== undefined) {
      setRelated(db, row.id, resolveRelated(db, refs));
      newRelated = relatedKeys(db, [row.id]).get(row.id) ?? [];
      if (newRelated.join() !== oldRelated.join()) {
        changes.relatedIssues = { from: oldRelated, to: newRelated };
      }
    }
    if (Object.keys(changes).length === 0) return toNote(db, epic, row, oldRelated);
    const at = now.toISOString();
    const updated = { ...row, fields: JSON.stringify(after), editedAt: at };
    db.update(epicNotes)
      .set({ fields: updated.fields, editedAt: at })
      .where(eq(epicNotes.id, row.id))
      .run();
    recordActivity(db, actor, {
      boardId: getBoardRow(db, epic.boardKey).id,
      issueId: epic.id,
      noteId: row.id,
      action: "epic_note.edited",
      changes,
      at,
    });
    return toNote(db, epic, updated, newRelated);
  });
}
