# Asking a question ends the claim instead of waiting for an answer

When an agent needs a person's decision, it asks one or more **questions** as part of a needs-a-person hand-back: its claim ends, the issue's readiness becomes Needs info, and the run goes straight on to claim next. We rejected letting a run keep its claim and poll for the answer, because cloud loops cannot sit idle and a held claim would hide the issue from every other run for hours. Ending the claim this way is not a send-back, so asking never counts toward the drop to Needs triage.

A question carries two to four options, a recommended option with a reason and Markdown context, so a person can decide in one tap from the **question queue**; free text is always allowed. When the last open question on an issue is answered the issue returns to Ready for agent (the person may pick Ready for human or Needs triage instead), and claim next returns the answered questions with the issue, so whichever run picks it up next gets the decision without reading comments. There is no preference for the agent that asked.

## Consequences

- Needs info always means "open questions waiting on a person"; Ready for human never carries a question and means the work itself needs a person.
- No limit on questions per hand-back; the issue waits until all are answered or withdrawn. Questions never expire; withdrawing one (with a reason) drops the issue to Needs triage.
- An answer is recorded as an epic Decision only when the person ticks "Record as a Decision on the epic" (off by default).
- Any actor may ask through the API and MCP; agents only on the issue their run holds.
- The queue is ordered by how many open issues wait behind the question's issue, then age, then rank, and sits in the main navigation with a count badge.
- Answering from inside Discord or Telegram is a stretch goal; v1 notifications link to the queue.
