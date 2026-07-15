import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { DomainException } from '../exceptions/domain.exception';

/**
 * The generous, catch-all per-IP rate limiter for authenticated routes that
 * have no bespoke tier of their own (reservations, clients, providers,
 * payouts, admin, token refresh/logout). This is defense-in-depth against a
 * leaked/compromised token or blunt-force abuse hammering a single IP — not a
 * precision limit like the OTP or payment-callback tiers (docs/roadmap.md §G:
 * "everything else generous defaults").
 *
 * Same shape as the other named-tier guards: the only override is the
 * rejection, so a limit hit comes back as the standard translated
 * { error: { code, message } } envelope instead of throttler's raw 429 text.
 */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(): Promise<void> {
    throw new DomainException('TOO_MANY_REQUESTS');
  }
}
