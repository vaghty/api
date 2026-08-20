import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { ReconciliationStatus } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One night's answer to the only question that matters in a custodial
 * system: does the money we say we are holding actually exist?
 *
 * The ledger is our source of truth for *who owns what*; Vandar is the
 * source of truth for *how much there is*. Those two numbers must agree, and
 * when they do not, somebody has to know before a provider's payout bounces.
 *
 * Deliberately never auto-corrects. A mismatch means one of the two sides is
 * wrong, and which one it is decides the fix — writing a plug entry to make
 * the numbers agree would destroy the only evidence of what happened.
 */
@Entity('reconciliation_runs')
export class ReconciliationRun extends BaseEntity {
  /** The day being reconciled, in Tehran terms. */
  @Index()
  @Column({ type: 'date' })
  runDate: string;

  @Column({
    type: 'enum',
    enum: ReconciliationStatus,
    default: ReconciliationStatus.PENDING,
  })
  status: ReconciliationStatus;

  /** What our ledger says is in the Vandar pool. */
  @Column({
    type: 'bigint',
    transformer: bigintNumberTransformer,
    nullable: true,
  })
  ledgerCashRial: number | null;

  /** What Vandar says, converted from Toman at the adapter edge. */
  @Column({
    type: 'bigint',
    transformer: bigintNumberTransformer,
    nullable: true,
  })
  gatewayBalanceRial: number | null;

  /** gateway − ledger. Signed: negative means the pool is short. */
  @Column({
    type: 'bigint',
    transformer: bigintNumberTransformer,
    nullable: true,
  })
  differenceRial: number | null;

  /** Outstanding client + provider + escrow liabilities at run time. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  escrowOutstandingRial: number;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  clientLiabilityRial: number;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  providerLiabilityRial: number;

  /** Ledger self-consistency, independent of anything Vandar says. */
  @Column({ type: 'boolean', default: true })
  invariantsHealthy: boolean;

  @Column({ type: 'jsonb', nullable: true })
  findings: Record<string, unknown> | null;

  @Column({ type: 'timestamptz', nullable: true })
  completedAt: Date | null;
}
