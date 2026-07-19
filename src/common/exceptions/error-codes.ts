import { HttpStatus } from '@nestjs/common';

/**
 * Single source of truth for every machine-readable error code the API can
 * emit (§E of docs/roadmap.md). Adding a code = add a row to §E here AND to
 * BOTH src/i18n/{en,fa}/errors.json, in the same commit — the locale-parity
 * spec plus this type together make "code without a translation" a build
 * failure, not a production surprise.
 */
export const ErrorCodes = {
  VALIDATION_ERROR: { status: HttpStatus.BAD_REQUEST },
  UNAUTHORIZED: { status: HttpStatus.UNAUTHORIZED },
  OTP_INVALID: { status: HttpStatus.UNAUTHORIZED },
  OTP_EXPIRED: { status: HttpStatus.UNAUTHORIZED },
  OTP_MAX_ATTEMPTS: { status: HttpStatus.UNAUTHORIZED },
  OTP_RATE_LIMITED: { status: HttpStatus.TOO_MANY_REQUESTS },
  OTP_COOLDOWN: { status: HttpStatus.TOO_MANY_REQUESTS },
  REFRESH_TOKEN_INVALID: { status: HttpStatus.UNAUTHORIZED },
  FORBIDDEN: { status: HttpStatus.FORBIDDEN },
  FORBIDDEN_NOT_OWNER: { status: HttpStatus.FORBIDDEN },
  NOT_FOUND: { status: HttpStatus.NOT_FOUND },
  PROVIDER_NOT_FOUND: { status: HttpStatus.NOT_FOUND },
  USERNAME_TAKEN: { status: HttpStatus.CONFLICT },
  USERNAME_RESERVED: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  USERNAME_ALREADY_SET: { status: HttpStatus.CONFLICT },
  SERVICE_NOT_AVAILABLE: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  SLOT_UNAVAILABLE: { status: HttpStatus.CONFLICT },
  HOLD_EXPIRED: { status: HttpStatus.CONFLICT },
  /**
   * Online payment is switched off (config `payments.enabled`), so a booking
   * with a non-zero total cannot be created. 503 rather than 422: the request
   * is well-formed and will succeed unchanged once the gateway is live —
   * this is a temporary capability gap, not a client mistake.
   */
  PAYMENTS_DISABLED: { status: HttpStatus.SERVICE_UNAVAILABLE },
  /** Confirm/pay called on a reservation that costs nothing. */
  PAYMENT_NOT_REQUIRED: { status: HttpStatus.CONFLICT },
  INVALID_STATE_TRANSITION: { status: HttpStatus.CONFLICT },
  CANCEL_WINDOW_CLOSED: { status: HttpStatus.CONFLICT },
  RESCHEDULE_PRICE_MISMATCH: { status: HttpStatus.CONFLICT },
  OUTCOME_TOO_EARLY: { status: HttpStatus.CONFLICT },
  OUTCOME_WINDOW_CLOSED: { status: HttpStatus.CONFLICT },
  DISPUTE_ALREADY_EXISTS: { status: HttpStatus.CONFLICT },
  DISPUTE_NOT_ALLOWED: { status: HttpStatus.CONFLICT },
  DISPUTE_ALREADY_RESOLVED: { status: HttpStatus.CONFLICT },
  PAYMENT_VERIFY_FAILED: { status: HttpStatus.CONFLICT },
  PHOTO_LIMIT_REACHED: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  INVALID_FILE_TYPE: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  FILE_TOO_LARGE: { status: HttpStatus.PAYLOAD_TOO_LARGE },
  EXCEPTION_IN_PAST: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  WORKING_HOURS_OVERLAP: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  DATE_OUT_OF_RANGE: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  TOO_MANY_REQUESTS: { status: HttpStatus.TOO_MANY_REQUESTS },
  INTERNAL_SERVER_ERROR: { status: HttpStatus.INTERNAL_SERVER_ERROR },
  INSUFFICIENT_WALLET_BALANCE: { status: HttpStatus.CONFLICT },
  INVALID_FEE_AMOUNT: { status: HttpStatus.UNPROCESSABLE_ENTITY },
} as const;

export type ErrorCode = keyof typeof ErrorCodes;
