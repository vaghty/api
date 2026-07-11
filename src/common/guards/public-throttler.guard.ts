import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { DomainException } from '../exceptions/domain.exception';

/**
 * The per-IP rate limiter for /public/* — a scraping-resistance floor, not a
 * security boundary (these endpoints are meant to be publicly readable). It
 * uses the 'public' named throttler (see app.module.ts's ThrottlerModule
 * config), which is sized far looser than the OTP tier since a real client
 * legitimately polls availability while browsing a booking page.
 *
 * Same shape as OtpThrottlerGuard: the only override is the rejection, so a
 * limit hit comes back as the standard translated { error: { code, message } }
 * envelope instead of throttler's raw 429 text.
 */
@Injectable()
export class PublicThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(): Promise<void> {
    throw new DomainException('TOO_MANY_REQUESTS');
  }
}
