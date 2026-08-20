import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Client } from '../../clients/entities/client.entity';
import { CredibilityTier } from '../../../common/enums';

/**
 * A client's booking reliability, and the deposit floor it earns them.
 *
 * The revenue document calls this the data asset no Iranian competitor can
 * copy (docs/سند-مدل-درآمدی-Vaghty.md §4.5): it cannot be built from
 * features, only from transaction history. It is also the zero-cash-cost
 * incentive the doc recommends — rather than paying clients to behave well,
 * good behaviour simply buys them a smaller deposit next time.
 *
 * `effectiveMinDepositBp` is the only field the booking path reads. Two
 * no-shows inside the window push it to 10000 — a 100% floor at every
 * provider, not just the one they stood up.
 *
 * Counts are stored rather than recomputed per booking because the rolling
 * window makes the query non-trivial and the hold path is latency-sensitive;
 * a nightly sweep keeps them honest as strikes age out.
 */
@Entity('client_credibility')
export class ClientCredibility extends BaseEntity {
  @ManyToOne(() => Client, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  clientId: string;

  @Column({ type: 'enum', enum: CredibilityTier, default: CredibilityTier.NEW })
  tier: CredibilityTier;

  /** No-shows inside the rolling window. */
  @Column({ type: 'int', default: 0 })
  noShowCount: number;

  /** Cancellations inside the paid tiers — a weaker signal, tracked separately. */
  @Column({ type: 'int', default: 0 })
  lateCancelCount: number;

  @Column({ type: 'int', default: 0 })
  completedCount: number;

  /**
   * The floor this client carries everywhere. Zero means "no personal
   * minimum" — the service and platform floors still apply.
   */
  @Column({ type: 'int', default: 0 })
  effectiveMinDepositBp: number;

  @Column({ type: 'timestamptz', nullable: true })
  lastRecalculatedAt: Date | null;
}
