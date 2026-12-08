import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { openApiDocument } from "./index.ts";

describe("openapi.json", () => {
  it("matches the generated document (run `pnpm openapi` to update it)", async () => {
    const committed = JSON.parse(
      await readFile(new URL("../../../openapi.json", import.meta.url), "utf8"),
    );
    expect(committed).toEqual(JSON.parse(JSON.stringify(openApiDocument())));
  });
});
