import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { DomainException } from '../exceptions/domain.exception';

/**
 * The per-IP rate limiter for /auth/otp/*. This is the second, independent
 * layer of OTP protection — the first is the per-phone count enforced in the
 * DB by OtpService. Together they mean neither a botnet spreading one phone
 * across many IPs nor a single IP cycling many phones can farm free SMS.
 *
 * The only behavioural change over the stock ThrottlerGuard is the rejection:
 * instead of throttler's raw 429 text we raise the catalog OTP_RATE_LIMITED so
 * the response comes out as the standard translated { error: { code, message } }
 * envelope, and the frontend can switch on the same code as the per-phone cap.
 * Client tracking stays the default (req.ip), which is the real client IP here
 * because the Fastify adapter runs with trustProxy enabled.
 */
@Injectable()
export class OtpThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(): Promise<void> {
    throw new DomainException('OTP_RATE_LIMITED');
  }
}
