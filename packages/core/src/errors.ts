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
  internal: { status: 500 },
} as const satisfies Record<string, { status: number }>;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  hint: string;
}

export class AshlogError extends Error {
  readonly code: ErrorCode;
  readonly hint: string;

  constructor(code: ErrorCode, message: string, hint: string) {
    super(message);
    this.name = "AshlogError";
    this.code = code;
    this.hint = hint;
  }

  get status(): number {
    return ERROR_CODES[this.code].status;
  }

  toBody(): ErrorBody {
    return { code: this.code, message: this.message, hint: this.hint };
  }
}

export function notFound(message: string, hint: string): AshlogError {
  return new AshlogError("not_found", message, hint);
}

export function validationFailed(message: string, hint: string): AshlogError {
  return new AshlogError("validation_failed", message, hint);
}

export function conflict(message: string, hint: string): AshlogError {
  return new AshlogError("conflict", message, hint);
}
