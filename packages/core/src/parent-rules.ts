import { eq } from "drizzle-orm";
import type { Database } from "./db/index.ts";
import { issues } from "./db/schema.ts";
import { AshlogError, hierarchyInvalid } from "./errors.ts";
import { getIssue, type Issue } from "./issues.ts";

/** True when some issue sits under `issue`. */
function hasChildren(db: Database, issue: Issue): boolean {
  return (
    db.select({ id: issues.id }).from(issues).where(eq(issues.parentId, issue.id)).get() !==
    undefined
  );
}

/** Refuses a parent that breaks the three-level hierarchy (ADR 0002). */
export function checkParent(db: Database, child: Issue, parent: Issue): void {
  // Walk up from the new parent: meeting the child means it would be its own ancestor.
  const path = [parent];
  for (let at = parent; at.id !== child.id && at.parentKey !== null; ) {
    at = getIssue(db, at.parentKey);
    path.push(at);
  }
  if (path.at(-1)?.id === child.id) {
    const loop = [child, ...path].map((i) => i.key).join(" > ");
    throw new AshlogError(
      "parent_cycle",
      `${child.key} cannot sit under ${parent.key}: it would be its own ancestor (${loop}, each under the next).`,
      `Clear or change ${parent.key}'s parent first.`,
    );
  }
  if (child.type === "epic") {
    throw hierarchyInvalid(
      `${child.key} is an epic, and an epic never has a parent.`,
      "Change its ticket type first, or put other issues under it instead.",
    );
  }
  if (parent.boardKey !== child.boardKey) {
    throw hierarchyInvalid(
      `${parent.key} is on board ${parent.boardKey}, not ${child.boardKey}: a parent must be on the same board.`,
      "Pick a parent on the issue's own board.",
    );
  }
  if (parent.type !== "epic") {
    if (parent.parentKey !== null && getIssue(db, parent.parentKey).type !== "epic") {
      throw hierarchyInvalid(
        `${parent.key} is a sub-issue, and nothing can sit below a sub-issue.`,
        `Put ${child.key} under ${parent.parentKey} instead.`,
      );
    }
    if (hasChildren(db, child)) {
      throw hierarchyInvalid(
        `${child.key} has children, so it cannot become a sub-issue of ${parent.key}.`,
        "Put it under an epic, or move its children out first.",
      );
    }
  }
}
