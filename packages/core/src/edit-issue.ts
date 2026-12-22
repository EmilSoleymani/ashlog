import { z } from "zod";
import { type Actor, checkActor } from "./actors.ts";
import { type Database, transact } from "./db/index.ts";
import { conflict } from "./errors.ts";
import { setParent } from "./hierarchy.ts";
import { IssueReposInputSchema, setIssueRepos } from "./issue-repos.ts";
import {
  getIssue,
  type Issue,
  MoveIssueSchema,
  moveIssue,
  parse,
  UpdateIssueSchema,
  updateIssue,
} from "./issues.ts";
import { labelIssue, unlabelIssue } from "./labels.ts";

const IssueRef = z.union([z.string().min(1), z.number().int()]);
const LabelRef = z.union([z.string().min(1), z.number().int()]);

/**
 * Every change `update_issue` can make in one call: the issue's fields, its column and place,
 * its parent, its labels and its repos. Only the fields that are sent change.
 */
export const EditIssueSchema = UpdateIssueSchema.extend({
  /** The column to move to (its status); the issue's own column when only `position` is sent. */
  columnId: MoveIssueSchema.shape.columnId,
  /** Where in the column; top when a columnId is sent without one. */
  position: MoveIssueSchema.shape.position.removeDefault().optional(),
  /** The new parent's key or id, or null to clear it. */
  parent: IssueRef.nullable().optional(),
  /** Labels of the issue's board to attach, by name or id; ones it has already are skipped. */
  addLabels: z.array(LabelRef).max(50).optional(),
  /** Labels of its board to detach, by name or id; ones it does not have are skipped. */
  removeLabels: z.array(LabelRef).max(50).optional(),
  /** The issue's own repos (owner/name, from the board's watched repos), replacing the old list; [] inherits again. People only. */
  repos: IssueReposInputSchema.optional(),
});
export type EditIssueInput = z.input<typeof EditIssueSchema>;

/**
 * Applies every change sent in one transaction, through the same rules as each single change
 * (updateIssue, moveIssue, setParent, labelIssue, unlabelIssue, setIssueRepos), so the held-issue limit and
 * every other check apply. Any failure undoes the whole edit. With `if_version`, the edit
 * applies only if the issue is still at that version when the edit starts; each change then
 * records its own activity and bumps the version.
 *
 * The parent is cleared before the fields change and set after them, so an issue can leave its
 * parent and become an epic, or stop being an epic and get a parent, in one call.
 */
export function editIssue(
  db: Database,
  actor: Actor,
  ref: string | number,
  input: EditIssueInput,
  now = new Date(),
): Issue {
  checkActor(actor);
  const {
    if_version: ifVersion,
    columnId,
    position,
    parent,
    addLabels = [],
    removeLabels = [],
    repos,
    ...fields
  } = parse(EditIssueSchema, input);
  return transact(db, () => {
    const issue = getIssue(db, ref);
    if (ifVersion !== undefined && ifVersion !== issue.version) {
      throw conflict(
        `Issue ${issue.key} is at version ${issue.version}, not ${ifVersion}.`,
        "Someone changed it since you read it. Check `current`, then retry with its version.",
        issue,
      );
    }
    const id = issue.id;
    if (parent === null) setParent(db, actor, id, { parent: null }, now);
    if (Object.keys(fields).length > 0) updateIssue(db, actor, id, fields, now);
    if (parent !== undefined && parent !== null) setParent(db, actor, id, { parent }, now);
    if (columnId !== undefined || position !== undefined) {
      moveIssue(db, actor, id, { columnId, position }, now);
    }
    for (const label of addLabels) labelIssue(db, actor, id, { label }, now);
    for (const label of removeLabels) unlabelIssue(db, actor, id, label, now);
    if (repos !== undefined) setIssueRepos(db, actor, getIssue(db, id), repos, now.toISOString());
    return getIssue(db, id);
  });
}
