/**
 * Shared type guard for narrowing an unknown caught error to a raw `pg`
 * driver error carrying a given SQLSTATE code. Used by AllExceptionsFilter
 * (translating 23P01/23505 into the error envelope) and by
 * ReservationsService.confirmPayment (detecting the cancelled_client ->
 * confirmed exclusion-constraint race) — one implementation so both call
 * sites can never disagree about how a Postgres error is recognized.
 */
export function isPostgresErrorCode(
  error: unknown,
  sqlstate: string,
): error is { code: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === sqlstate
  );
}
