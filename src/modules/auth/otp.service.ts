import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OtpCodeRepository } from './repositories/otp-code.repository';
import { OtpPurpose } from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  constantTimeEquals,
  generateOtpCode,
  hashWithPepper,
} from '../../common/utils/crypto.util';

/**
 * Owns the OTP *code* lifecycle and nothing else (SRP): generate, store hashed,
 * count for rate-limiting, verify with attempt-locking, consume. It knows
 * nothing about Clients/Providers/Admins, JWTs, or SMS — AuthService composes
 * this with those. Keeping it request-free and subject-free is what makes the
 * whole guess-locking/consume state machine unit-testable in isolation.
 *
 * Codes are only ever stored as hashWithPepper() digests; the plaintext exists
 * just long enough to be returned from issue() and handed to the SMS sender.
 */
@Injectable()
export class OtpService {
  constructor(
    private readonly otpCodeRepository: OtpCodeRepository,
    private readonly config: ConfigService,
  ) {}

  /**
   * Issues a fresh code for (phone, purpose): enforces the per-phone hourly cap
   * (the DB-counted layer of defense — the per-IP throttler on the route is the
   * independent second layer), invalidates any still-active previous code so
   * only one is ever live, then inserts the new one hashed. Returns the
   * plaintext once so the caller can SMS it; it is never persisted in the clear.
   */
  async issue(
    phone: string,
    purpose: OtpPurpose,
  ): Promise<{ code: string; expiresInSeconds: number }> {
    const now = new Date();
    const perPhoneCap = this.config.getOrThrow<number>(
      'throttle.otpPerPhonePerHour',
    );
    const oneHourAgo = new Date(now.getTime() - 3_600_000);
    const recentRequests = await this.otpCodeRepository.countRequestsSince(
      phone,
      oneHourAgo,
    );
    if (recentRequests >= perPhoneCap) {
      throw new DomainException('OTP_RATE_LIMITED');
    }

    // One active code per (phone, purpose): asking for a new code kills the old.
    await this.otpCodeRepository.invalidateActive(phone, purpose);

    const length = this.config.getOrThrow<number>('otp.length');
    const ttlSeconds = this.config.getOrThrow<number>('otp.ttlSeconds');
    const code = generateOtpCode(length);
    await this.otpCodeRepository.insert({
      phone,
      purpose,
      codeHash: hashWithPepper(code),
      expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
    });

    return { code, expiresInSeconds: ttlSeconds };
  }

  /**
   * Verifies a submitted code, consuming it on success. Resolves silently when
   * the code is correct and throws the precise catalog error otherwise. The
   * attempt is counted BEFORE the comparison so a wrong guess always costs an
   * attempt even if the caller disconnects mid-request, and a code that crosses
   * OTP_MAX_ATTEMPTS is burned immediately rather than left for more guessing.
   * A consumed code can never verify again (findActive filters consumedAt),
   * which makes both replay and re-guess-after-success impossible.
   */
  async verify(
    phone: string,
    purpose: OtpPurpose,
    code: string,
  ): Promise<void> {
    const now = new Date();
    const row = await this.otpCodeRepository.findActive(phone, purpose, now);
    // No live code: expired, already consumed, or never requested. One error
    // for all three so a probe can't distinguish "expired" from "never sent".
    if (!row) {
      throw new DomainException('OTP_EXPIRED');
    }

    const maxAttempts = this.config.getOrThrow<number>('otp.maxAttempts');
    const attempts = await this.otpCodeRepository.incrementAttempts(row.id);
    if (attempts > maxAttempts) {
      // Too many guesses on this code — burn it so no further attempt can land,
      // and force the user to request a brand new one.
      await this.otpCodeRepository.markConsumed(row.id);
      throw new DomainException('OTP_MAX_ATTEMPTS');
    }

    const matches = constantTimeEquals(hashWithPepper(code), row.codeHash);
    if (!matches) {
      throw new DomainException('OTP_INVALID');
    }

    // Correct: consume immediately so it can never be replayed.
    await this.otpCodeRepository.markConsumed(row.id);
  }
}
