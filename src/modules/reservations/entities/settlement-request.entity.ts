import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from './reservation.entity';
import { Provider } from '../../providers/entities/provider.entity';
import { SettlementRequestStatus } from '../../../common/enums';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * «درخواست تسویه» — the provider asking the client, in the app, to pay the
 * balance they still owe.
 *
 * This exists to close what the revenue document calls the platform's blind
 * spot (docs/سند-مدل-درآمدی-Vaghty.md §2.3). If the remainder is handed over
 * in cash at the chair, Vaghty never learns the real GMV, cannot prove to a
 * salon what its visibility package actually sold, and has to take the
 * provider's word for the commission base. One tap that sends the client a
 * pay link fixes all three.
 *
 * Deliberately NOT mandatory. Removing the in-person option outright would
 * add friction and lose bookings; the product answer is to make the online
 * path the easy one and record the offline one honestly when it happens.
 *
 * Expires on purpose: a pay link that stays live indefinitely turns into a
 * surprise charge days after the visit.
 */
@Entity('settlement_requests')
@Index(['reservationId'])
export class SettlementRequest extends BaseEntity {
  @ManyToOne(() => Reservation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Column({ type: 'uuid' })
  reservationId: string;

  @ManyToOne(() => Provider, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'requested_by_provider_id' })
  requestedByProvider: Provider;

  @Column({ type: 'uuid' })
  requestedByProviderId: string;

  /** Snapshotted from the reservation's remainder when the request was raised. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;

  @Column({
    type: 'enum',
    enum: SettlementRequestStatus,
    default: SettlementRequestStatus.PENDING,
  })
  status: SettlementRequestStatus;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  /** The capture this request produced, once the client actually pays. */
  @Column({ type: 'uuid', nullable: true })
  paymentId: string | null;
}
