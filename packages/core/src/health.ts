import { VERSION } from "./version.ts";

export interface Health {
  status: "ok";
  version: string;
}

export function getHealth(): Health {
  return { status: "ok", version: VERSION };
}
