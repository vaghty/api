import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Payout } from './payout.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * Which specific reservations were paid out in which batch, and how much of
 * the payout each one contributed. Without this, a Payout row is just a
 * number with a date range attached — impossible to audit or reconstruct if
 * a dispute comes in after the fact. Every reservation should appear in at
 * most one PayoutLineItem ever (enforced by the unique index) — a
 * reservation gets paid out exactly once.
 */
@Entity('payout_line_items')
export class PayoutLineItem extends BaseEntity {
  @ManyToOne(() => Payout, (payout) => payout.lineItems, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'payout_id' })
  payout: Payout;

  @Column({ type: 'uuid' })
  payoutId: string;

  @ManyToOne(() => Reservation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  reservationId: string;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  amountRial: number;
}
