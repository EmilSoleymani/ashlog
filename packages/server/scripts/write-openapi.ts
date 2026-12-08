import { writeFile } from "node:fs/promises";
import { openApiDocument } from "../src/index.ts";

const target = new URL("../../../openapi.json", import.meta.url);
await writeFile(target, `${JSON.stringify(openApiDocument(), null, 2)}\n`);
console.log(`Wrote ${target.pathname}`);
