import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import {
  LeadSource,
  LeadTopic,
  NotificationStatus,
} from '../../../common/enums';

/**
 * Someone who filled in a form on the marketing site and wants to be called
 * back — an investor, a would-be partner, or neither.
 *
 * ── WHY THIS TABLE EXISTS AT ALL ──────────────────────────────────────────
 *
 * The brief was "send it to my phone by SMS, no email". A send-only path would
 * have been less code, and it would lose the lead outright whenever Kavenegar
 * is down, rate-limits us, or the operator's phone rejects the message. This
 * row is what makes a failed send replayable instead of gone.
 *
 * It is also what lets the SMS be short. Persian is UCS-2 on the wire — 70
 * characters per segment, not 160 — so `message` is truncated in the SMS body
 * and read in full from here. See LeadsProcessor.
 *
 * ── WHY IT IS NOT A `notifications` ROW ───────────────────────────────────
 *
 * `notifications.recipientId` is a non-null uuid paired with an
 * AuthSubjectType, i.e. a client, a provider or an admin. The recipient here
 * is the platform operator's own phone number, read from config — not a row in
 * any of those tables. Widening that schema to admit a fourth, subject-less
 * recipient kind would touch the table every money path writes to, for the
 * benefit of one marketing form.
 */
@Entity('leads')
// The duplicate/abuse check reads the most recent rows for one phone. Ordered
// DESC because that query never wants the oldest.
@Index(['phone', 'createdAt'])
export class Lead extends BaseEntity {
  @Column({ type: 'varchar', length: 60 })
  name: string;

  /** E.164, canonicalised by normalizeIranPhone() before it ever reaches here. */
  @Column({ type: 'varchar', length: 16 })
  phone: string;

  @Column({ type: 'enum', enum: LeadTopic })
  topic: LeadTopic;

  @Column({ type: 'enum', enum: LeadSource })
  source: LeadSource;

  @Column({ type: 'text', nullable: true })
  message: string | null;

  /**
   * SHA-256 of the caller's IP mixed with OTP_PEPPER.
   *
   * Enough to answer "was this the same submitter?" during an abuse
   * investigation, and useless to anyone who steals the table: a raw address in
   * a marketing-leads table is PII we have no reason to hold. The pepper is
   * what stops the hash being reversible by walking the IPv4 space, which is a
   * 4-billion-entry rainbow table anyone can build in an afternoon.
   */
  @Column({ type: 'varchar', length: 64, nullable: true })
  ipHash: string | null;

  /** Reuses NotificationStatus rather than declaring a parallel enum with the same three members. */
  @Index()
  @Column({
    type: 'enum',
    enum: NotificationStatus,
    default: NotificationStatus.PENDING,
  })
  smsStatus: NotificationStatus;

  @Column({ type: 'timestamptz', nullable: true })
  smsSentAt: Date | null;
}
