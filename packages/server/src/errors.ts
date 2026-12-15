import { type Actor, AshlogError, type ErrorBody, validationFailed } from "@ashlog/core";
import type { Hook } from "@hono/zod-openapi";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export const ErrorSchema = z
  .object({
    code: z.string().openapi({ example: "not_found" }),
    message: z.string(),
    hint: z.string(),
  })
  .openapi("Error");

export function errorResponse(c: Context, err: AshlogError) {
  return c.json<ErrorBody>(err.toBody(), err.status as ContentfulStatusCode);
}

/** Every request carries its actor: whoever the change is made as. */
export type AppEnv = {
  Variables: {
    actor: Actor;
    /** The browser session cookie's secret, when the request was authorized by it. */
    session?: string;
  };
};

export function newRouter() {
  return new OpenAPIHono<AppEnv>({ defaultHook: validationHook });
}

/** Request validation failures from route schemas become validation_failed errors. */
// biome-ignore lint/suspicious/noExplicitAny: the hook applies to every route's input shape
export const validationHook: Hook<any, any, any, any> = (result, c) => {
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
    return errorResponse(
      c,
      validationFailed(
        `Invalid request${where}: ${issue?.message ?? "validation failed"}.`,
        "Check the request against openapi.json.",
      ),
    );
  }
};

export function handleError(err: Error, c: Context) {
  if (err instanceof AshlogError) return errorResponse(c, err);
  console.error(err);
  return errorResponse(
    c,
    new AshlogError("internal", "Something went wrong.", "Check the server log for details."),
  );
}
