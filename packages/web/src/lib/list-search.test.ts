import { describe, expect, it } from "vitest";
import { filterSearch, filtersOf, validateListSearch } from "./list-search.ts";

describe("List view search params", () => {
  it("reads comma-separated filters and drops values that cannot be one", () => {
    expect(
      filtersOf({ type: "bug,chore,task,bug", status: "4,x,7", epic: "ash-2, ASH-3" }),
    ).toEqual({ type: ["bug", "task"], status: [4, 7], epic: ["ASH-2", "ASH-3"] });
    expect(filtersOf({})).toEqual({ type: [], status: [], epic: [] });
  });

  it("takes a lone status the router parsed as a number", () => {
    expect(validateListSearch({ status: 4 })).toEqual({ status: "4" });
  });

  it("keeps the open issue and leaves empty filters out", () => {
    expect(
      validateListSearch({ issue: "ash-1", modal: "true", type: "", epic: "ash-2", other: 1 }),
    ).toEqual({ issue: "ASH-1", modal: true, epic: "ASH-2" });
    expect(validateListSearch({ modal: true })).toEqual({});
  });

  it("writes filters back as comma-separated params", () => {
    expect(filterSearch({ type: ["bug", "task"], status: [4], epic: [] })).toEqual({
      type: "bug,task",
      status: "4",
      epic: undefined,
    });
  });
});
