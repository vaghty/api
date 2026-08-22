import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  OneToOne,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';
import { Client } from '../../clients/entities/client.entity';
import { ReservationLineItem } from './reservation-line-item.entity';
import { Dispute } from './dispute.entity';
import { Payment } from '../../payments/entities/payment.entity';
import {
  CancelledBy,
  RemainderStatus,
  ReservationStatus,
} from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * The one table with a database-level guarantee beyond what decorators can
 * express: a Postgres EXCLUDE constraint (added in the initial migration)
 * makes it physically impossible for two rows with status IN ('held',
 * 'confirmed') to have an overlapping [startTime, endTime) for the same
 * provider. Application logic enforces everything else about a reservation;
 * the database enforces this one thing on its own, independent of app bugs
 * or request-level race conditions.
 */
@Entity('reservations')
@Index(['providerId', 'startTime'])
@Index(['clientId'])
@Check(`"end_time" > "start_time"`)
@Check(`"total_price_rial" >= 0`)
@Check(`"deposit_rial" >= 0`)
@Check(`"guarantee_fee_rial" >= 0`)
@Check(`"remainder_rial" >= 0`)
@Check(`"deposit_floor_bp" >= 0 AND "deposit_floor_bp" <= 10000`)
export class Reservation extends BaseEntity {
  @ManyToOne(() => Provider, (provider) => provider.reservations, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  @ManyToOne(() => Client, (client) => client.reservations, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Column({ type: 'uuid' })
  clientId: string;

  @Column({ type: 'timestamptz' })
  startTime: Date;

  @Column({ type: 'timestamptz' })
  endTime: Date;

  /** Sum of the line items' priceRialSnapshot at creation time — denormalized here for fast reads. This is the SERVICE price only; it does not include bookingFeeRial below. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  totalPriceRial: number;

  /**
   * The platform's fixed fee, snapshotted from PlatformSettingsService at
   * hold-creation time (docs/final-product.md §6, docs/roadmap-v1-core.md
   * §1.2) — never re-read later, so an admin changing the fee mid-flight
   * can never alter an already-held reservation's numbers. The client's
   * total due is totalPriceRial + bookingFeeRial, computed at the DTO/
   * response layer, never stored as a third redundant column.
   */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  bookingFeeRial: number;

  @Column({ type: 'int' })
  totalDurationMin: number;

  @Index()
  @Column({
    type: 'enum',
    enum: ReservationStatus,
    default: ReservationStatus.HELD,
  })
  status: ReservationStatus;

  /** Only meaningful while status = 'held'. The hold-expiry queue job reads this to decide what to clean up. */
  @Column({ type: 'timestamptz', nullable: true })
  holdExpiresAt: Date | null;

  @Column({ type: 'enum', enum: CancelledBy, nullable: true })
  cancelledBy: CancelledBy | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  /** Optional client-supplied reason on cancellation (docs/final-product.md §19) — free text, never required, turns "why didn't this happen" into a pattern later. Not surfaced to the counterparty. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  cancellationReason: string | null;

  /** Set when the provider records completed / no_show_client via PATCH /reservations/:id/outcome. */
  @Column({ type: 'timestamptz', nullable: true })
  outcomeRecordedAt: Date | null;

  /**
   * SettlementService's decision (settlement.calculator.ts), persisted once
   * at cancel/outcome time and read later — never recomputed — by the
   * payout aggregation, exactly mirroring how bookingFeeRial above is
   * snapshotted rather than re-derived. Null until a settlement decision
   * exists (a HELD or freshly-CONFIRMED reservation has neither). Zero is a
   * valid, meaningful value (a full-refund outcome pays the provider/
   * platform nothing) — distinct from null ("not decided yet").
   */
  @Column({
    type: 'bigint',
    transformer: bigintNumberTransformer,
    nullable: true,
  })
  settlementProviderPayableRial: number | null;

  @Column({
    type: 'bigint',
    transformer: bigintNumberTransformer,
    nullable: true,
  })
  settlementPlatformFeeRial: number | null;

  @OneToMany(() => ReservationLineItem, (lineItem) => lineItem.reservation, {
    cascade: true,
  })
  lineItems: ReservationLineItem[];

  /**
   * Up to two: the deposit taken at booking, and the remainder if the client
   * settled it in the app rather than at the chair.
   */
  @OneToMany(() => Payment, (payment) => payment.reservation)
  payments: Payment[];

  @OneToOne(() => Dispute, (dispute) => dispute.reservation, { nullable: true })
  dispute: Dispute | null;

  // ── Pricing snapshot ────────────────────────────────────────────────
  //
  // Every rate the money rules need, frozen at hold-creation time. None of
  // this is ever re-read from platform_settings at settlement: an admin
  // raising the commission on Tuesday must not silently re-price a booking
  // sold on Monday. It is the same discipline ReservationLineItem already
  // applies to service prices, extended to the rules themselves.

  /** Effective floor actually applied, after the three layers were resolved. */
  @Column({ type: 'int', default: 3000 })
  depositFloorBp: number;

  /** What the client chose to pay up front — between the floor and the full price. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  depositRial: number;

  /** «ضمانت نوبت», 3% of the service price capped, charged with the deposit. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  guaranteeFeeRial: number;

  /** Service price minus deposit: owed at the chair or through request-to-settle. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  remainderRial: number;

  /**
   * How much of `depositRial + guaranteeFeeRial` was paid from the client's
   * in-app credit instead of the gateway.
   *
   * Written ONLY in the transaction that posts the ledger entry debiting the
   * wallet, so a non-zero value here always has a matching posting. There is
   * no "pending" state: a hold that expires was never charged, because
   * nothing is written until it is paid.
   */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, default: 0 })
  walletAppliedRial: number;

  @Column({
    type: 'enum',
    enum: RemainderStatus,
    default: RemainderStatus.NOT_DUE,
  })
  remainderStatus: RemainderStatus;

  /** Commission rate in force when this booking was made. */
  @Column({ type: 'int', default: 0 })
  commissionRateBp: number;

  /**
   * Whether this booking owes commission at all — decided once, at hold
   * time, from attribution and booking history. Frozen because the answer
   * must not change if the client later books again, or if the provider adds
   * their number to the roster after the fact.
   */
  @Column({ type: 'boolean', default: false })
  commissionApplies: boolean;

  // Cancellation-tier thresholds, snapshotted for the same reason.
  @Column({ type: 'int', default: 48 })
  cancelFarHours: number;

  @Column({ type: 'int', default: 24 })
  cancelNearHours: number;

  @Column({ type: 'int', default: 5000 })
  cancelMidPenaltyBp: number;

  /** How long escrow waits after the appointment before auto-releasing. */
  @Column({ type: 'int', default: 24 })
  disputeWindowHours: number;

  /** Goodwill credit on provider fault, charged to the provider. */
  @Column({ type: 'int', default: 1000 })
  providerCompensationRateBp: number;

  /**
   * Set the first time this reservation is settled. The idempotency guard
   * for SettlementService — a second settle call on the same booking is a
   * no-op rather than a second movement of money.
   */
  @Column({ type: 'timestamptz', nullable: true })
  settlementSettledAt: Date | null;
}
