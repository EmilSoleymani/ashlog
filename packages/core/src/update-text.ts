// The Update text rules on their own, with no database imports, so the web UI
// can count words and find issue keys as an Update is typed
// (`@ashlog/core/update-text`) with the same rules the core enforces.

/** The most words an Update may hold (CONTEXT.md: Update). */
export const UPDATE_WORD_LIMIT = 250;

/** Counts words as runs of non-whitespace. */
export function countWords(body: string): number {
  return body.split(/\s+/).filter((w) => w.length > 0).length;
}

/** A board key (BOARD_KEY_PATTERN), a dash and an issue number, standing alone. */
const KEY_IN_TEXT = /(?<![A-Za-z0-9-])[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*(?![A-Za-z0-9-])/g;

/**
 * The issue keys typed in a text (`ASH-14`), each once, in the order first
 * typed. Only the shape is checked: a key may name no issue.
 */
export function issueKeysIn(text: string): string[] {
  const keys = new Set<string>();
  for (const m of text.matchAll(KEY_IN_TEXT)) keys.add(m[0]);
  return [...keys];
}
