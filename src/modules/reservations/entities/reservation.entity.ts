import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
  OneToMany,
  OneToOne,
  Index,
  Check,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Provider } from '../../providers/entities/provider.entity';
import { Client } from '../../clients/entities/client.entity';
import { ReservationLineItem } from './reservation-line-item.entity';
import { Dispute } from './dispute.entity';
import { Payment } from '../../payments/entities/payment.entity';
import { ReservationStatus, CancelledBy } from '../../../common/enums';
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
  @Column({ type: 'bigint', transformer: bigintNumberTransformer, nullable: true })
  settlementProviderPayableRial: number | null;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer, nullable: true })
  settlementPlatformFeeRial: number | null;

  @OneToMany(() => ReservationLineItem, (lineItem) => lineItem.reservation, {
    cascade: true,
  })
  lineItems: ReservationLineItem[];

  @OneToOne(() => Payment, (payment) => payment.reservation)
  payment: Payment;

  @OneToOne(() => Dispute, (dispute) => dispute.reservation, { nullable: true })
  dispute: Dispute | null;
}
