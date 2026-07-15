import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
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
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Issues a fresh code for (phone, purpose): enforces the per-phone hourly cap
   * (the DB-counted layer of defense — the per-IP throttler on the route is the
   * independent second layer), invalidates any still-active previous code so
   * only one is ever live, then inserts the new one hashed. Returns the
   * plaintext once so the caller can SMS it; it is never persisted in the clear.
   *
   * The count-check and the insert run inside ONE transaction, serialized by a
   * Postgres advisory lock keyed on this phone (`pg_advisory_xact_lock`,
   * released automatically at commit/rollback) — without it, two truly
   * concurrent requests for the same phone can both read the count before
   * either one's insert lands, and both pass the cap check (observed directly
   * under load: 15 concurrent requests against a 5/hour cap produced 15
   * rows). Locking on `hashtext(phone)` rather than the phone string itself
   * keeps the lock key a plain int4; a hash collision between two different
   * phone numbers only costs an unrelated, harmless moment of serialization,
   * never a correctness issue, since the count/insert queries still filter on
   * the real phone string.
   */
  async issue(
    phone: string,
    purpose: OtpPurpose,
  ): Promise<{ code: string; expiresInSeconds: number }> {
    return this.dataSource.transaction(async (em) => {
      await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [phone]);

      const now = new Date();
      const perPhoneCap = this.config.getOrThrow<number>(
        'throttle.otpPerPhonePerHour',
      );
      const oneHourAgo = new Date(now.getTime() - 3_600_000);
      const recentRequests = await this.otpCodeRepository.countRequestsSince(
        phone,
        oneHourAgo,
        em,
      );
      if (recentRequests >= perPhoneCap) {
        throw new DomainException('OTP_RATE_LIMITED');
      }

      // One active code per (phone, purpose): asking for a new code kills the old.
      await this.otpCodeRepository.invalidateActive(phone, purpose, em);

      const length = this.config.getOrThrow<number>('otp.length');
      const ttlSeconds = this.config.getOrThrow<number>('otp.ttlSeconds');
      const code = generateOtpCode(length);
      await this.otpCodeRepository.insert(
        {
          phone,
          purpose,
          codeHash: hashWithPepper(code),
          expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
        },
        em,
      );

      return { code, expiresInSeconds: ttlSeconds };
    });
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
