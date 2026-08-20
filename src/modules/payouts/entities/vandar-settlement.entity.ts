import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Payout } from './payout.entity';
import { VandarSettlementStatus } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * Our mirror of one real bank transfer at Vandar.
 *
 * Separate from `Payout` because the two answer different questions. A payout
 * is our decision to pay a provider; this is what the gateway did about it,
 * including the parts we do not control — the bank rejecting it, the fee they
 * charged, the receipt they issued.
 *
 * `trackId` is our own payout id, sent to Vandar as their idempotency key.
 * That is what makes a retried submission safe: Vandar processes one
 * settlement per track_id per business, so a duplicated job cannot produce a
 * second real transfer.
 *
 * `status` mirrors Vandar's own vocabulary verbatim, including their spelling
 * of CANCELED — this column records what they told us, and "correcting" it
 * would make comparison against their API lie.
 */
@Entity('vandar_settlements')
export class VandarSettlement extends BaseEntity {
  @ManyToOne(() => Payout, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'payout_id' })
  payout: Payout;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  payoutId: string;

  /** Our idempotency key at Vandar. Equal to payoutId, stored explicitly. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64 })
  trackId: string;

  /** Vandar's own id for the settlement, once they accept it. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  gatewaySettlementId: string | null;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;

  /** Vandar's fee for moving the money. Recorded as a ledger expense on completion. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  wageRial: number;

  @Column({
    type: 'enum',
    enum: VandarSettlementStatus,
    default: VandarSettlementStatus.PENDING,
  })
  status: VandarSettlementStatus;

  @Column({ type: 'boolean', default: false })
  isInstant: boolean;

  @Column({ type: 'varchar', length: 255, nullable: true })
  receiptUrl: string | null;

  /** Drives the polling backoff; the webhook only nudges this earlier. */
  @Column({ type: 'timestamptz', nullable: true })
  lastPolledAt: Date | null;

  /** Set once the terminal outcome has been reflected in the ledger. */
  @Column({ type: 'timestamptz', nullable: true })
  reconciledAt: Date | null;
}
