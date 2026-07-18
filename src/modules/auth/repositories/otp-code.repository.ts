import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, MoreThan, Repository } from 'typeorm';
import { OtpCode } from '../entities/otp-code.entity';
import { OtpPurpose } from '../../../common/enums';

type OtpInsertData = Pick<
  OtpCode,
  'phone' | 'purpose' | 'codeHash' | 'expiresAt'
>;

/**
 * The ONLY class allowed to touch TypeORM for the otp_codes table. Codes are
 * stored hashed (never plain text) so a DB leak alone can't yield a usable
 * code — see the entity's own header comment for the full threat model.
 */
@Injectable()
export class OtpCodeRepository {
  constructor(
    @InjectRepository(OtpCode) private readonly repo: Repository<OtpCode>,
  ) {}

  private scoped(em?: EntityManager): Repository<OtpCode> {
    return em ? em.getRepository(OtpCode) : this.repo;
  }

  /**
   * consumedAt IS NULL AND expiresAt > now, newest first — the single-active-code
   * lookup, used both by verify() and by issue()'s cooldown check. Accepts `em`
   * (like the other transaction-aware methods here) because issue() calls this
   * inside the same advisory-locked transaction as its cap check and insert.
   */
  findActive(
    phone: string,
    purpose: OtpPurpose,
    now: Date,
    em?: EntityManager,
  ): Promise<OtpCode | null> {
    return this.scoped(em).findOne({
      where: { phone, purpose, consumedAt: IsNull(), expiresAt: MoreThan(now) },
      order: { createdAt: 'DESC' },
    });
  }

  insert(data: OtpInsertData, em?: EntityManager): Promise<OtpCode> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * Marks every currently-active code for (phone, purpose) as consumed.
   * Requesting a fresh code kills any still-valid previous one — the
   * single-active-code policy. A bulk update touching zero-or-many rows, so
   * it returns void rather than a single canonical row.
   */
  async invalidateActive(
    phone: string,
    purpose: OtpPurpose,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update(
      { phone, purpose, consumedAt: IsNull() },
      { consumedAt: new Date() },
    );
  }

  /**
   * ATOMIC `UPDATE ... SET attempts = attempts + 1 RETURNING attempts` — NOT
   * a read-then-write. Two parallel wrong guesses against the same code must
   * both increment and both observe a correct post-increment count; a
   * read-modify-write here would let one of two concurrent bad guesses
   * silently disappear from the count.
   */
  async incrementAttempts(id: string): Promise<number> {
    const result = await this.repo
      .createQueryBuilder()
      .update(OtpCode)
      .set({ attempts: () => '"attempts" + 1' })
      .where('id = :id', { id })
      .returning(['attempts'])
      .execute();
    // `.raw` is typed `any` by TypeORM — narrow it explicitly rather than
    // letting an unsafe `any` access leak into the return value.
    const raw = result.raw as Array<{ attempts: number }>;
    return Number(raw[0].attempts);
  }

  async markConsumed(id: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).update({ id }, { consumedAt: new Date() });
  }

  /**
   * created_at >= since, purpose-agnostic on purpose — per-phone OTP-request
   * rate limiting. Accepts `em` (unlike other plain reads in this class)
   * because OtpService.issue() runs this check inside the SAME transaction
   * that holds its per-phone advisory lock — the count and the eventual
   * insert must observe each other, which only holds if both run on the one
   * connection the lock is scoped to, not a different connection pulled
   * from the pool.
   */
  countRequestsSince(
    phone: string,
    since: Date,
    em?: EntityManager,
  ): Promise<number> {
    return this.scoped(em).countBy({ phone, createdAt: MoreThan(since) });
  }
}
