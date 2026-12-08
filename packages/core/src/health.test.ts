import { describe, expect, it } from "vitest";
import { getHealth, VERSION } from "./index.ts";

describe("getHealth", () => {
  it("reports ok and the package version", () => {
    expect(getHealth()).toEqual({ status: "ok", version: VERSION });
  });
});
