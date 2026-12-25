export class ProfileNotFoundError extends Error {
  readonly code = "PROFILE_NOT_FOUND";
  readonly status = 404;

  constructor(message = "Research profile not found for the authenticated user.") {
    super(message);
    this.name = "ProfileNotFoundError";
  }
}

export class ProfileUserNotFoundError extends Error {
  readonly code = "USER_NOT_FOUND";
  readonly status = 404;

  constructor(message = "Authenticated user record not found.") {
    super(message);
    this.name = "ProfileUserNotFoundError";
  }
}

export class ProfileValidationError extends Error {
  readonly code:
    | "INVALID_INTERESTS"
    | "UNKNOWN_INTEREST_SLUGS"
    | "INVALID_USER_ID"
    | "INVALID_ACADEMIC_FIELD";
  readonly status = 400;
  readonly details?: Record<string, unknown>;

  constructor(
    code:
      | "INVALID_INTERESTS"
      | "UNKNOWN_INTEREST_SLUGS"
      | "INVALID_USER_ID"
      | "INVALID_ACADEMIC_FIELD",
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ProfileValidationError";
    this.code = code;
    this.details = details;
  }
}

export class InvalidRecipientError extends Error {
  readonly code = "INVALID_RECIPIENT";
  readonly status = 400;

  constructor(message = "A valid verified recipient email address is required.") {
    super(message);
    this.name = "InvalidRecipientError";
  }
}
