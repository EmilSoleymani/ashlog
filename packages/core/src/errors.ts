// The one list of error codes shared by HTTP, MCP and the CLI (ADR 0010).
export const ERROR_CODES = {
  not_found: { status: 404 },
  validation_failed: { status: 400 },
  conflict: { status: 409 },
  board_key_invalid: { status: 400 },
  board_key_taken: { status: 409 },
  board_key_immutable: { status: 400 },
  column_category_required: { status: 409 },
  column_not_empty: { status: 409 },
  hierarchy_invalid: { status: 409 },
  parent_cycle: { status: 409 },
  link_invalid: { status: 409 },
  link_cycle: { status: 409 },
  label_name_taken: { status: 409 },
  label_archived: { status: 409 },
  label_other_board: { status: 400 },
  issue_closed: { status: 409 },
  issue_claimed: { status: 409 },
  issue_not_claimed: { status: 409 },
  run_holds_claim: { status: 409 },
  questions_open: { status: 409 },
  question_closed: { status: 409 },
  comment_not_author: { status: 403 },
  not_an_epic: { status: 409 },
  update_too_long: { status: 400 },
  destination_not_https: { status: 400 },
  destination_unresolvable: { status: 400 },
  destination_private: { status: 400 },
  secret_env_invalid: { status: 400 },
  secret_env_missing: { status: 400 },
  unauthorized: { status: 401 },
  token_read_only: { status: 403 },
  person_only: { status: 403 },
  last_person_token: { status: 409 },
  agent_only: { status: 403 },
  outside_held_issue: { status: 403 },
  run_required: { status: 403 },
  origin_not_allowed: { status: 403 },
  rate_limited: { status: 429 },
  github_read_only: { status: 403 },
  github_failed: { status: 502 },
  github_token_refused: { status: 400 },
  github_app_refused: { status: 400 },
  webhook_refused: { status: 401 },
  payload_too_large: { status: 413 },
  repo_not_reachable: { status: 400 },
  ci_reporting_taken: { status: 409 },
  repo_not_watched: { status: 400 },
  internal: { status: 500 },
} as const satisfies Record<string, { status: number }>;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  hint: string;
  /** The current state of what the caller tried to change, on a version conflict. */
  current?: unknown;
}

export class AshlogError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;
  readonly current: unknown;

  constructor(code: ErrorCode, message: string, hint: string, current?: unknown) {
    super(message);
    this.name = "AshlogError";
    this.code = code;
    this.hint = hint;
    this.current = current;
  }

  get status(): number {
    return ERROR_CODES[this.code].status;
  }

  toBody(): ErrorBody {
    const body: ErrorBody = { code: this.code, message: this.message, hint: this.hint };
    if (this.current !== undefined) body.current = this.current;
    return body;
  }
}

export function notFound(message: string, hint: string): AshlogError {
  return new AshlogError("not_found", message, hint);
}

export function validationFailed(message: string, hint: string): AshlogError {
  return new AshlogError("validation_failed", message, hint);
}

export function conflict(message: string, hint: string, current?: unknown): AshlogError {
  return new AshlogError("conflict", message, hint, current);
}

export function hierarchyInvalid(message: string, hint: string): AshlogError {
  return new AshlogError("hierarchy_invalid", message, hint);
}

export function issueClosed(message: string, hint: string): AshlogError {
  return new AshlogError("issue_closed", message, hint);
}
