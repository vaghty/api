import { Entity, Column, OneToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { AttributionSource } from '../../../common/enums';

/**
 * How one booking reached us. Exactly one row per reservation, written at
 * hold time and never updated.
 *
 * It exists because "who brought this client" is a money question, not an
 * analytics one: it decides whether the provider owes 10% commission. The
 * decision itself is frozen onto the reservation (`commissionApplies`); this
 * row is the evidence for it, which matters the first time a provider asks
 * why they were charged.
 *
 * Immutable by intent. Re-deriving attribution later — after the client has
 * booked again, or after the provider has added their number to the roster —
 * would produce a different answer than the one the client was quoted.
 */
@Entity('booking_attributions')
export class BookingAttribution extends BaseEntity {
  @OneToOne(() => Reservation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  reservationId: string;

  @Column({ type: 'enum', enum: AttributionSource })
  source: AttributionSource;

  /** Which deeplink, when the source was one. Plain column: the link may later be revoked. */
  @Column({ type: 'uuid', nullable: true })
  deeplinkId: string | null;

  /** Free-form campaign tag carried through from the link, for reporting. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  campaignRef: string | null;

  /**
   * When the client first touched this provider's page, if we saw it — which
   * can be days before the booking. Kept separate from `capturedAt` so the
   * gap between interest and commitment stays measurable.
   */
  @Column({ type: 'timestamptz', nullable: true })
  firstTouchAt: Date | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  capturedAt: Date;
}
