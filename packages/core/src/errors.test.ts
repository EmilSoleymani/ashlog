import { describe, expect, it } from "vitest";
import { AshlogError, conflict, ERROR_CODES, notFound, validationFailed } from "./index.ts";

describe("AshlogError", () => {
  it("carries a code, message and hint, and maps the code to an HTTP status", () => {
    const err = notFound("Board ASH not found.", "List boards with GET /boards.");
    expect(err).toBeInstanceOf(AshlogError);
    expect(err.status).toBe(404);
    expect(err.toBody()).toEqual({
      code: "not_found",
      message: "Board ASH not found.",
      hint: "List boards with GET /boards.",
    });
  });

  it("maps every code", () => {
    expect(validationFailed("m", "h").status).toBe(400);
    expect(conflict("m", "h").status).toBe(409);
    expect(new AshlogError("internal", "m", "h").status).toBe(500);
    expect(Object.keys(ERROR_CODES).sort()).toEqual([
      "agent_only",
      "board_key_immutable",
      "board_key_invalid",
      "board_key_taken",
      "ci_reporting_taken",
      "column_category_required",
      "column_not_empty",
      "comment_not_author",
      "conflict",
      "destination_not_https",
      "destination_private",
      "destination_unresolvable",
      "github_app_refused",
      "github_failed",
      "github_read_only",
      "github_token_refused",
      "hierarchy_invalid",
      "internal",
      "issue_claimed",
      "issue_closed",
      "issue_not_claimed",
      "label_archived",
      "label_name_taken",
      "label_other_board",
      "last_person_token",
      "link_cycle",
      "link_invalid",
      "not_an_epic",
      "not_found",
      "origin_not_allowed",
      "outside_held_issue",
      "parent_cycle",
      "payload_too_large",
      "person_only",
      "question_closed",
      "questions_open",
      "rate_limited",
      "repo_not_reachable",
      "repo_not_watched",
      "run_holds_claim",
      "run_required",
      "secret_env_invalid",
      "secret_env_missing",
      "token_read_only",
      "unauthorized",
      "update_too_long",
      "validation_failed",
      "webhook_refused",
    ]);
  });
});
