import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { OtpPurpose } from '../../../common/enums';

/**
 * The code itself is hashed, never stored in plain text — a leaked database
 * row shouldn't hand out a valid, usable OTP even in the couple of minutes
 * before it expires. `attempts` lets the verify endpoint lock a code out
 * after a few wrong guesses, independent of request-level rate limiting on
 * the endpoint itself. No FK to Client/Provider/Admin: at request time, for a
 * first-time signup, that record doesn't exist yet.
 */
@Entity('otp_codes')
@Index(['phone', 'purpose'])
export class OtpCode extends BaseEntity {
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  @Column({ type: 'enum', enum: OtpPurpose })
  purpose: OtpPurpose;

  @Column({ type: 'varchar', length: 255 })
  codeHash: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'smallint', default: 0 })
  attempts: number;

  @Column({ type: 'timestamptz', nullable: true })
  consumedAt: Date | null;
}
