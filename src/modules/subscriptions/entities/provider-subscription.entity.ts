import { Entity, Column, Index, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';
import {
  SubscriptionPlanCode,
  SubscriptionStatus,
} from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One provider's current plan and period.
 *
 * Unique per provider: a salon has exactly one plan at a time, and a change
 * of tier rewrites this row rather than stacking a second subscription whose
 * entitlements would have to be merged.
 *
 * Renewal is funded from the provider's wallet, which is the whole reason
 * the ledger came first — a salon that earned 8M this fortnight can pay for
 * next month's plan without a card, and the platform never has to chase it.
 */
@Entity('provider_subscriptions')
export class ProviderSubscription extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'uuid' })
  providerId: string;

  @ManyToOne(() => Provider, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'enum', enum: SubscriptionPlanCode })
  planCode: SubscriptionPlanCode;

  @Column({
    type: 'enum',
    enum: SubscriptionStatus,
    default: SubscriptionStatus.TRIALING,
  })
  status: SubscriptionStatus;

  @Column({ type: 'timestamptz' })
  periodStart: Date;

  /** When entitlements lapse unless renewal succeeds. */
  @Index()
  @Column({ type: 'timestamptz' })
  periodEnd: Date;

  @Column({ type: 'boolean', default: true })
  autoRenew: boolean;

  /** What was actually charged last period — the plan price can change. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  lastChargedRial: number;

  @Column({ type: 'timestamptz', nullable: true })
  lastRenewedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;
}
