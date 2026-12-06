# A model tier recommends a class of model and filters claim next

Owners run several scheduled loops on different models and want the expensive ones spent only on work that needs them. So every issue carries a **model tier**: Frontier, Standard or Light. The tiers are fixed and the same on every board, like status categories, so an agent can rely on them. They name a class of model, not a vendor's product: the docs give an example mapping (Frontier for an Opus-class model, Standard for a Sonnet-class model, Light for a Haiku-class model doing docs updates, one-line changes and dependency bumps) and say plainly that each owner decides how to map them. Ashlog never checks which model a run actually uses; the tier is a recommendation. We rejected describing the work's difficulty instead (Hard / Normal / Light): the field exists to route loops, so it is named for what loops do with it.

An issue without its own tier takes its parent's, and when the whole chain sets none the board's default tier applies (a board setting, Standard by default), the same way repos inherit. People set the tier on any issue. Agents may set it only on sub-issues they create under the issue they hold, the same limit ADR 0003 puts on readiness.

**Claim next** takes an optional list of tiers. Without one, any tier is considered and the tier plays no part in order: rework first, then rank (ADR 0007). With one, only pickable issues of the named tiers are considered, and there is never a fallback to tiers the run did not name. An owner usually prefers an idle Opus loop to one spending Opus tokens on Standard work, so a loop that names only Frontier gets only Frontier. An owner who wants that spend opts in by naming several tiers; then the order is rework first, then higher tier first (Frontier, Standard, Light), then rank, so the loop still does the work it is best suited for before cheaper work. Rework stays first because an open pull request waiting on fixes blocks a person's review.

## Consequences

- A run may report its model as free text when it starts. The roster and the card show it next to the issue's tier, with no matching or warnings.
- Send-backs never change the tier. After two in a row the issue drops to Needs triage (ADR 0003), and a person re-tiers it there if that is the fix; a give-up summary may suggest a higher tier.
- The agent protocol (MCP instructions and `GET /agent-protocol`) and the README explain the tiers, the example mapping, that they are only guidance, and that naming several tiers is an opt-in to spending a bigger model on cheaper work. The issue page and API show whether a tier is set on the issue, inherited or the board default.
- Model tiers are a likely input to per-board auto-merge criteria, decided separately and experimental (#31).
