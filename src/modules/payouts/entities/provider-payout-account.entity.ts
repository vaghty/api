import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';

/**
 * Where a provider's earnings actually go.
 *
 * Verification is not paperwork: an IBAN typo sends real money to a stranger,
 * and Iranian bank transfers are not reversible on request. So an account is
 * unusable until Vandar confirms both that the IBAN exists and that it
 * belongs to the person who owns the business — two separate inquiries, each
 * of which costs money, which is why the result is cached here rather than
 * re-checked on every payout (docs/vandar.md §7).
 *
 * `verifiedAt` is the gate. A null means no payout can be made, and editing
 * the IBAN clears it — a changed account is an unverified account, and
 * treating it otherwise would make the whole check bypassable by editing.
 */
@Entity('provider_payout_accounts')
export class ProviderPayoutAccount extends BaseEntity {
  @ManyToOne(() => Provider, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  providerId: string;

  /** IR + 24 digits. */
  @Column({ type: 'varchar', length: 26 })
  iban: string;

  /** The account holder's national code, checked against the IBAN. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  nationalCode: string | null;

  /** Whom the bank says the account belongs to, as returned by the inquiry. */
  @Column({ type: 'varchar', length: 160, nullable: true })
  ownerName: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  bankName: string | null;

  /** Null until both inquiries pass. No payout may be made before then. */
  @Column({ type: 'timestamptz', nullable: true })
  verifiedAt: Date | null;

  /** Why the last verification attempt failed, for the provider to act on. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  verificationError: string | null;
}
