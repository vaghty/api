import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { DomainException } from '../exceptions/domain.exception';

/**
 * The per-IP rate limiter for /payments/callback/:gateway. This route is
 * public (the gateway's own redirect target) but its legitimate traffic
 * volume is inherently low — one hit per checkout, from the gateway or a
 * user's own browser — so it gets a tighter ceiling than the generic
 * 'public' scraping floor (docs/roadmap.md §G: "payment callback ~30/min/IP").
 *
 * Same shape as the other named-tier guards: the only override is the
 * rejection, so a limit hit comes back as the standard translated
 * { error: { code, message } } envelope instead of throttler's raw 429 text.
 */
@Injectable()
export class PaymentCallbackThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(): Promise<void> {
    throw new DomainException('TOO_MANY_REQUESTS');
  }
}
