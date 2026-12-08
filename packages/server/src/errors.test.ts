import { conflict, createTestDatabase, notFound } from "@ashlog/core";
import { createRoute, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

function appThrowing(err: Error) {
  const app = createApp({ db: createTestDatabase() });
  app.get("/boom", () => {
    throw err;
  });
  return app;
}

describe("errors over HTTP", () => {
  it("returns a core error as { code, message, hint } with its mapped status", async () => {
    const res = await appThrowing(notFound("Board ASH not found.", "List boards.")).request(
      "/boom",
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      code: "not_found",
      message: "Board ASH not found.",
      hint: "List boards.",
    });

    const clash = await appThrowing(conflict("Stale version.", "Re-read it.")).request("/boom");
    expect(clash.status).toBe(409);
    expect(await clash.json()).toMatchObject({ code: "conflict" });
  });

  it("hides unexpected errors behind an internal error", async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const res = await appThrowing(new Error("secret detail")).request("/boom");
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toMatchObject({ code: "internal" });
      expect(JSON.stringify(body)).not.toContain("secret detail");
    } finally {
      console.error = original;
    }
  });

  it("answers an unknown route with not_found", async () => {
    const res = await createApp({ db: createTestDatabase() }).request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found", hint: expect.any(String) });
  });

  it("turns a request that fails its schema into validation_failed", async () => {
    const app = createApp({ db: createTestDatabase() });
    app.openapi(
      createRoute({
        method: "get",
        path: "/echo",
        request: { query: z.object({ n: z.coerce.number().int() }) },
        responses: { 200: { description: "ok" } },
      }),
      (c) => c.body(null, 200),
    );
    const res = await app.request("/echo?n=abc");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "validation_failed",
      message: expect.stringContaining("n"),
    });
  });
});
