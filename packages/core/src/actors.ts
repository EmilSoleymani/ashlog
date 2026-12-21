import { z } from "zod";
import { ACTOR_KINDS } from "./db/schema.ts";
import { AshlogError } from "./errors.ts";

/**
 * Whoever makes a change (CONTEXT.md: Actor): a person, or an agent by its name.
 * An agent acts through a run, whose id it carries.
 */
export const ActorSchema = z.object({
  kind: z.enum(ACTOR_KINDS),
  id: z.string().min(1),
  /** The agent's run that made the change; never set for a person. */
  runId: z.number().int().optional(),
});
export type Actor = z.infer<typeof ActorSchema>;

/** The single owner every board belongs to in v1 (CONTEXT.md: Owner). */
export const DEFAULT_OWNER_ID = "default";

/** The default owner acting as a person: the actor of every request until tokens land. */
export const DEFAULT_PERSON: Actor = Object.freeze({ kind: "person", id: DEFAULT_OWNER_ID });

/** GitHub itself: the actor of changes the pull request poller records (ADR 0007). */
export const GITHUB_ACTOR: Actor = Object.freeze({ kind: "github", id: "GitHub" });

/** Every write calls this first, so no write path can run without an actor. */
export function checkActor(actor: unknown): Actor {
  const result = ActorSchema.safeParse(actor);
  if (result.success) return result.data;
  throw new AshlogError(
    "internal",
    "A change was attempted without an actor.",
    "Every write must say who made it.",
  );
}
