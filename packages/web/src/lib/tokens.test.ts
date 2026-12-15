import { describe, expect, it } from "vitest";
import { DEFAULT_EXPIRY, EXPIRY_CHOICES, expiryStatus } from "./tokens.ts";

const now = new Date("2026-12-15T12:00:00Z");
const token = (expiresAt: string | null, warnings: ("never_expires" | "expires_soon")[] = []) => ({
  expiresAt,
  warnings,
});

describe("expiry choices", () => {
  it("default to 90 days and end with never, the only choice without a day count", () => {
    expect(DEFAULT_EXPIRY).toBe("90");
    expect(EXPIRY_CHOICES.map((c) => c.value)).toContain(DEFAULT_EXPIRY);
    expect(EXPIRY_CHOICES.at(-1)).toMatchObject({ value: "never", days: null });
    expect(EXPIRY_CHOICES.slice(0, -1).every((c) => typeof c.days === "number")).toBe(true);
    expect(Math.max(...EXPIRY_CHOICES.map((c) => c.days ?? 0))).toBe(365);
  });
});

describe("expiryStatus", () => {
  it("shows a never-expiring token in red", () => {
    expect(expiryStatus(token(null, ["never_expires"]), now)).toEqual({
      label: "Never expires",
      tone: "danger",
    });
  });

  it("warns when under a week is left, with the date", () => {
    expect(expiryStatus(token("2026-12-18T12:00:00Z", ["expires_soon"]), now)).toEqual({
      label: "Expires soon: Dec 18, 2026",
      tone: "warn",
    });
  });

  it("names a token past its expiry as expired", () => {
    expect(expiryStatus(token("2026-12-14T12:00:00Z", ["expires_soon"]), now)).toEqual({
      label: "Expired Dec 14, 2026",
      tone: "danger",
    });
  });

  it("shows the date otherwise", () => {
    expect(expiryStatus(token("2027-03-15T12:00:00Z"), now)).toEqual({
      label: "Mar 15, 2027",
      tone: "normal",
    });
  });
});
