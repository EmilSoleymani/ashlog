import { describe, expect, it } from "vitest";
import { ago, duration } from "./time.ts";

const now = new Date("2026-12-15T12:00:00Z");
const before = (seconds: number) => new Date(now.getTime() - seconds * 1000);

describe("duration", () => {
  it("picks the largest whole unit", () => {
    expect(duration(before(45), now)).toBe("45 s");
    expect(duration(before(60), now)).toBe("1 min");
    expect(duration(before(59 * 60 + 59), now)).toBe("59 min");
    expect(duration(before(3 * 3600 + 120), now)).toBe("3 h");
    expect(duration(before(2 * 86_400 + 7200), now)).toBe("2 d");
  });

  it("reads ISO strings and never goes negative", () => {
    expect(duration("2026-12-15T11:30:00Z", now)).toBe("30 min");
    expect(duration("2026-12-15T12:00:05Z", now)).toBe("0 s");
  });
});

describe("ago", () => {
  it("says just now under ten seconds, else how long ago", () => {
    expect(ago(before(9), now)).toBe("just now");
    expect(ago(before(10), now)).toBe("10 s ago");
    expect(ago(before(7200), now)).toBe("2 h ago");
  });
});
