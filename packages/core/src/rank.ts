// Ranks are fractional-index strings (CONTEXT.md: Rank). Higher sorts first. A
// key between any two others always exists, so moving an issue never renumbers
// its column. Digits are in ASCII order, which SQLite's default BINARY collation
// sorts correctly. A key never ends in the lowest digit, so there is always room
// below it.
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;

const digit = (c: string | undefined): number => (c === undefined ? 0 : DIGITS.indexOf(c));

/** A key strictly between `low` and `high`; "" is below every key, null above every key. */
export function rankBetween(low: string, high: string | null): string {
  if (high !== null && low >= high) throw new Error(`rank ${low} is not below ${high}`);
  if (high !== null) {
    let n = 0;
    while ((low[n] ?? DIGITS[0]) === high[n]) n++;
    if (n > 0) return high.slice(0, n) + rankBetween(low.slice(n), high.slice(n));
  }
  const a = digit(low[0]);
  const b = high === null ? BASE : digit(high[0]);
  if (b - a > 1) return DIGITS[Math.round((a + b) / 2)] as string;
  if (high !== null && high.length > 1) return high.slice(0, 1);
  return (DIGITS[a] as string) + rankBetween(low.slice(1), null);
}
