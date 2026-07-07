/**
 * The exact shape signed into every access token and attached to
 * `request.user` after JwtStrategy.validate(). One source of truth shared by
 * the strategy, the guards (RolesGuard reads `role`), the OwnershipGuard
 * (compares `sub`) and the @CurrentUser() decorator — so the token contract
 * lives in exactly one place instead of being re-declared per consumer.
 */
export interface JwtPayload {
  /** Client/Provider/Admin row id (the JWT subject). */
  sub: string;
  /** Drives RolesGuard authorization; matches AuthSubjectType values. */
  role: 'client' | 'provider' | 'admin';
  /**
   * E.164 phone — a convenience for logging/SMS lookups only. It is NEVER
   * displayed to the counterparty; cross-party number exchange happens solely
   * through confirmed-reservation response DTOs (product spec security rule).
   */
  phone: string;
}
