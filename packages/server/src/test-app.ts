import { createTestDatabase, createToken, DEFAULT_PERSON } from "@ashlog/core";
import { createApp } from "./app.ts";

/**
 * An app on an in-memory database whose `request` sends a fresh person token,
 * unless the request sets its own `authorization` header.
 */
export function testApp(db = createTestDatabase()) {
  const app = createApp({ db });
  const { secret } = createToken(db, DEFAULT_PERSON, { kind: "person", name: "tests" });
  const request = app.request;
  app.request = (input, init, ...rest) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${secret}`);
    return request(input, { ...init, headers }, ...rest);
  };
  return app;
}
