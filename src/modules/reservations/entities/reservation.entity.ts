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

  /** Sum of the line items' priceRialSnapshot at creation time — denormalized here for fast reads. */
  @Column({ type: 'bigint', transformer: bigintNumberTransformer })
  totalPriceRial: number;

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

  /** Set when the provider records completed / no_show_client via PATCH /reservations/:id/outcome. */
  @Column({ type: 'timestamptz', nullable: true })
  outcomeRecordedAt: Date | null;

  @OneToMany(() => ReservationLineItem, (lineItem) => lineItem.reservation, {
    cascade: true,
  })
  lineItems: ReservationLineItem[];

  @OneToOne(() => Payment, (payment) => payment.reservation)
  payment: Payment;

  @OneToOne(() => Dispute, (dispute) => dispute.reservation, { nullable: true })
  dispute: Dispute | null;
}
