// The board key rule on its own, with no database imports, so the web UI can
// check a key as it is typed (`@ashlog/core/board-key`) with the same rule the
// core enforces on create.

/** 2-10 uppercase letters or digits, starting with a letter. */
export const BOARD_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

export const BOARD_KEY_HINT =
  "Use 2-10 uppercase letters or digits, starting with a letter, such as ASH.";

/** What is wrong with a board key, or undefined when it is valid. */
export function boardKeyProblem(key: string): string | undefined {
  if (BOARD_KEY_PATTERN.test(key)) return undefined;
  if (key.length === 0) return "A board key is required.";
  if (!/^[A-Z]/.test(key)) return "A board key starts with a capital letter.";
  if (/[^A-Z0-9]/.test(key)) return "A board key holds only capital letters and digits.";
  if (key.length < 2) return "A board key is at least 2 characters.";
  return "A board key is at most 10 characters.";
}
