import {
  Entity,
  Column,
  Index,
  ManyToOne,
  JoinColumn,
  OneToMany,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Language } from '../../../common/enums';
import { Reservation } from '../../reservations/entities/reservation.entity';

/**
 * The entire identity of a client is a verified phone number — no password,
 * no required email. `phone` is E.164 format (e.g. +989123456789).
 */
@Entity('clients')
export class Client extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  @Column({ type: 'timestamptz', nullable: true })
  phoneVerifiedAt: Date | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  name: string | null;

  /**
   * Language for SMS and other out-of-band messages to this client. HTTP
   * responses use the per-request resolved language instead — this column
   * exists because queue processors have no request to resolve from.
   */
  @Column({ type: 'enum', enum: Language, default: Language.FA })
  preferredLang: Language;

  /**
   * Opt-in for non-transactional messages (win-back nudges, promotions,
   * streak messages) — separate from transactional SMS, which never needs
   * opt-in (docs/final-product.md §20). Default off: a client is opted in
   * only by an explicit action, never silently. Instrumented now; nothing
   * consumes it yet in this pass (docs/final-product.md §19's "instrument
   * now, activate later").
   */
  @Column({ type: 'boolean', default: false })
  marketingConsent: boolean;

  /**
   * Nullable self-reference for referral-chain measurement
   * (docs/final-product.md §14/§19) — the client who referred this one, if
   * any. No referral UI/redemption logic in this pass; instrumentation
   * only. onDelete SET NULL: losing the referrer's own account must never
   * cascade-delete this client.
   */
  @ManyToOne(() => Client, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'referred_by_id' })
  referredBy: Client | null;

  @Column({ type: 'uuid', nullable: true })
  referredById: string | null;

  @OneToMany(() => Reservation, (reservation) => reservation.client)
  reservations: Reservation[];
}
