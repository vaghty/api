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
  /**
   * The reservation exists and belongs to the caller, but there is no visit to
   * rate — it was cancelled, no-showed, or has not happened yet. Only a
   * `completed` booking can be reviewed, which is what makes a provider's
   * rating mean "people who actually sat in the chair".
   */
  REVIEW_NOT_ALLOWED: { status: HttpStatus.CONFLICT },
  REVIEW_ALREADY_EXISTS: { status: HttpStatus.CONFLICT },
  /**
   * The gateway refused to OPEN a checkout session. Nothing was charged and
   * no payment row exists.
   *
   * Distinct from PAYMENT_VERIFY_FAILED, which means the opposite end of the
   * flow: the client came back from the gateway and we could not confirm the
   * money is ours. Capture used to reuse that code, so a checkout that never
   * started reported itself as "the payment could not be verified" — which
   * sends everyone looking at the callback handler for a payment that does
   * not exist. The two failures need different investigations and now say so.
   */
  PAYMENT_CAPTURE_FAILED: { status: HttpStatus.BAD_GATEWAY },
  PAYMENT_VERIFY_FAILED: { status: HttpStatus.CONFLICT },
  PHOTO_LIMIT_REACHED: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  /**
   * PATCH /providers/me/photos/order was sent a list that is not exactly the
   * provider's current photo set — a missing id, an extra one, or one that
   * belongs to somebody else. 422 rather than 404: the request is
   * syntactically fine and names real-looking ids, it just does not describe
   * a reorder of this gallery. Nothing is applied.
   */
  PHOTO_ORDER_MISMATCH: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  INVALID_FILE_TYPE: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  FILE_TOO_LARGE: { status: HttpStatus.PAYLOAD_TOO_LARGE },
  EXCEPTION_IN_PAST: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  WORKING_HOURS_OVERLAP: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  DATE_OUT_OF_RANGE: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  TOO_MANY_REQUESTS: { status: HttpStatus.TOO_MANY_REQUESTS },
  INTERNAL_SERVER_ERROR: { status: HttpStatus.INTERNAL_SERVER_ERROR },
  INSUFFICIENT_WALLET_BALANCE: { status: HttpStatus.CONFLICT },
  INVALID_FEE_AMOUNT: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  // ── Money layer (the deposit/escrow/ledger pivot) ─────────────────────
  /**
   * A journal entry whose postings do not sum to zero, or that has fewer
   * than two legs, was rejected. This is always an internal bug — it is
   * never reachable from a well-formed request — but it gets a code so the
   * deferred zero-sum trigger and LedgerService fail identically and loudly.
   */
  LEDGER_IMBALANCE: { status: HttpStatus.INTERNAL_SERVER_ERROR },
  /** A second journal entry was posted with an already-used idempotency key. */
  DUPLICATE_LEDGER_TRANSACTION: { status: HttpStatus.CONFLICT },
  /** Chosen deposit is under the effective floor (service, platform, or credibility). */
  DEPOSIT_BELOW_FLOOR: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  /** Chosen deposit exceeds the service total — you cannot prepay more than 100%. */
  DEPOSIT_ABOVE_TOTAL: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  /** An admin submitted a platform setting outside its allowed range. */
  INVALID_FEE_CONFIG: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  /**
   * A provider tried to spend SMS or visibility credits they do not have.
   * Deliberately a refusal rather than an overage charge: the revenue doc is
   * explicit that a surprise invoice is how a small salon learns to distrust
   * a platform (docs/سند-مدل-درآمدی-Vaghty.md §5.2).
   */
  INSUFFICIENT_CREDITS: { status: HttpStatus.CONFLICT },
  /** A capability the provider's plan does not include. */
  ENTITLEMENT_REQUIRED: { status: HttpStatus.FORBIDDEN },
  /** A visibility placement has spent its whole budget. */
  PLACEMENT_BUDGET_EXHAUSTED: { status: HttpStatus.CONFLICT },
  /** A revenue line that is built but switched off for this deployment. */
  FEATURE_DISABLED: { status: HttpStatus.NOT_IMPLEMENTED },
  /** Release attempted on escrow already released or refunded. */
  ESCROW_ALREADY_RELEASED: { status: HttpStatus.CONFLICT },
  /** Request-to-settle on a reservation with nothing outstanding. */
  REMAINDER_NOT_DUE: { status: HttpStatus.CONFLICT },
  /** The remainder was already paid online or marked settled offline. */
  REMAINDER_ALREADY_SETTLED: { status: HttpStatus.CONFLICT },
  /** The pay-link for a remainder expired before the client used it. */
  SETTLEMENT_REQUEST_EXPIRED: { status: HttpStatus.CONFLICT },
  /** Payout attempted for a provider with no payout account on file. */
  PAYOUT_ACCOUNT_MISSING: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  /** The IBAN exists but has not passed Vandar IBAN + national-code verification. */
  PAYOUT_ACCOUNT_UNVERIFIED: { status: HttpStatus.UNPROCESSABLE_ENTITY },
  /**
   * The provider's wallet is negative (compensation charged, or a refund
   * landed after payout). Payouts are blocked until it is cleared — provider
   * wallets are the one account kind allowed to go below zero.
   */
  PROVIDER_BALANCE_NEGATIVE: { status: HttpStatus.CONFLICT },
  /** Gateway unreachable, timed out, or rate-limited. Transient by definition. */
  GATEWAY_UNAVAILABLE: { status: HttpStatus.SERVICE_UNAVAILABLE },
  /**
   * The bound gateway cannot do what was asked (e.g. settlement requested
   * while VANDAR_SETTLEMENT_ENABLED is false, or a release on Zarinpal).
   * Distinct from GATEWAY_UNAVAILABLE: retrying will never help.
   */
  GATEWAY_CAPABILITY_NOT_PROVISIONED: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
  },
  /** Refund requested outside the window, or beyond the refundable remainder. */
  REFUND_WINDOW_CLOSED: { status: HttpStatus.CONFLICT },
  /**
   * Below the gateway's own floor — 16,200 Rial on Vandar IPG, which is
   * sixteen times the figure their docs state (docs/vandar.md §3.1).
   * Rejected before the call so the client reads a translated sentence
   * rather than a raw Persian gateway string.
   */
  PAYMENT_AMOUNT_BELOW_MINIMUM: { status: HttpStatus.UNPROCESSABLE_ENTITY },
} as const;

export type ErrorCode = keyof typeof ErrorCodes;
