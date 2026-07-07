import { Entity, Column, ManyToOne, JoinColumn, Check } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from './reservation.entity';
import { Service } from '../../providers/entities/service.entity';
import { bigintNumberTransformer } from '../../../common/transformers/bigint-number.transformer';

/**
 * One row per service selected in a reservation (e.g. haircut + hair wash = 2
 * rows). name/duration/price are SNAPSHOTTED at booking time and never re-read
 * from the live Service row afterward — if a provider changes a service's
 * price next month, every historical reservation must keep showing what the
 * client actually paid at the time. `serviceId` is kept for reporting ("how
 * many haircuts booked this quarter"), but it is never the source of truth
 * for what this line item cost.
 *
 * Named ReservationLineItem rather than ReservationService specifically to
 * avoid colliding with the (near-certain) NestJS provider class name
 * `ReservationsService` in the same module.
 */
@Entity('reservation_line_items')
@Check(`"duration_min_snapshot" > 0`)
@Check(`"price_rial_snapshot" >= 0`)
export class ReservationLineItem extends BaseEntity {
  @ManyToOne(() => Reservation, (reservation) => reservation.lineItems, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Column({ type: 'uuid' })
  reservationId: string;

  @ManyToOne(() => Service, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'service_id' })
  service: Service;

  @Column({ type: 'uuid' })
  serviceId: string;

  @Column({ type: 'varchar', length: 120 })
  serviceNameSnapshot: string;

  @Column({ type: 'int' })
  durationMinSnapshot: number;

  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  priceRialSnapshot: number;
}
