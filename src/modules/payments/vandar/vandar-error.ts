/**
 * Vandar speaks three different error dialects depending on which service and
 * which failure you hit, and none of the three is documented as one of three.
 * Parsing them in one place keeps every adapter from re-deriving the mapping
 * badly.
 *
 *   1. IPG, ordinary failure     {"status":0,"message":"..."}
 *   2. IPG, validation/policy    {"status":0,"errors":["...","..."]}      HTTP 422
 *   3. Bearer services           {"status":0,"code":"not_enough_resource",
 *                                 "error":"...","errors":{"amount":["..."]}}
 *
 * Shape 2 was found only by calling the API (docs/vandar.md §3.0, §3.1) — it
 * is how an unlisted IP, an amount under the minimum, and an unregistered
 * callback domain all report themselves.
 */

export interface ParsedVandarError {
  /** Machine-readable where the response offered one, else a synthesized tag. */
  readonly code: string;
  /** Human text, joined when the gateway returned several complaints. */
  readonly message: string;
}

/** Codes we synthesize when Vandar gives us no machine-readable one. */
export const VANDAR_SYNTHETIC_CODES = {
  VALIDATION: 'vandar_validation_failed',
  UNAUTHORIZED: 'vandar_unauthorized',
  FORBIDDEN: 'vandar_forbidden',
  RATE_LIMITED: 'vandar_rate_limited',
  SERVER: 'vandar_server_error',
  TRANSPORT: 'vandar_transport_error',
  MALFORMED: 'vandar_malformed_response',
  UNKNOWN: 'vandar_unknown_error',
} as const;

interface RawVandarBody {
  status?: number;
  message?: string;
  error?: string;
  code?: string;
  errors?: unknown;
}

/** Flatten the `errors` field, which is an array on IPG and an object elsewhere. */
function collectErrorStrings(errors: unknown): string[] {
  if (Array.isArray(errors)) {
    return errors.filter((e): e is string => typeof e === 'string');
  }
  if (errors && typeof errors === 'object') {
    const values = Object.values(errors as Record<string, unknown>);
    const flattened: unknown[] = values.flatMap((value: unknown) =>
      Array.isArray(value) ? (value as unknown[]) : [value],
    );
    return flattened.filter((e): e is string => typeof e === 'string');
  }
  return [];
}

export function parseVandarError(
  httpStatus: number,
  body: unknown,
): ParsedVandarError {
  const raw = (body ?? {}) as RawVandarBody;
  const listed = collectErrorStrings(raw.errors);

  const message =
    listed.length > 0
      ? listed.join(' | ')
      : (raw.message ?? raw.error ?? `Vandar returned HTTP ${httpStatus}`);

  if (typeof raw.code === 'string' && raw.code.length > 0) {
    return { code: raw.code, message };
  }

  return { code: synthesizeCode(httpStatus, listed.length > 0), message };
}

function synthesizeCode(httpStatus: number, hadErrorList: boolean): string {
  if (httpStatus === 401) return VANDAR_SYNTHETIC_CODES.UNAUTHORIZED;
  if (httpStatus === 403) return VANDAR_SYNTHETIC_CODES.FORBIDDEN;
  if (httpStatus === 429) return VANDAR_SYNTHETIC_CODES.RATE_LIMITED;
  if (httpStatus >= 500) return VANDAR_SYNTHETIC_CODES.SERVER;
  if (hadErrorList || httpStatus === 422 || httpStatus === 400) {
    return VANDAR_SYNTHETIC_CODES.VALIDATION;
  }
  return VANDAR_SYNTHETIC_CODES.UNKNOWN;
}

/**
 * Whether retrying could plausibly succeed.
 *
 * The important half is what is NOT transient. An unlisted IP, an amount
 * below the gateway minimum, an unregistered callback domain and an
 * insufficient wallet balance all arrive as ordinary 4xx failures, and every
 * one of them will fail identically on the tenth attempt. Retrying them
 * spends the backoff budget and, worse, buries the actual diagnosis under a
 * pile of identical log lines.
 *
 * 401 is deliberately NOT transient here: the caller refreshes the token and
 * retries once explicitly, which is a different mechanism from backoff.
 */
export function isTransientVandarFailure(
  httpStatus: number,
  code: string,
): boolean {
  if (httpStatus === 429) return true;
  if (httpStatus >= 500) return true;
  if (code === VANDAR_SYNTHETIC_CODES.TRANSPORT) return true;
  if (code === VANDAR_SYNTHETIC_CODES.SERVER) return true;
  // Vandar's own "try again" code for their side being unavailable.
  if (code === 'server_error') return true;
  return false;
}
