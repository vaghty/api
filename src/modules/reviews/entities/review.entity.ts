import { Column, Entity, Index, JoinColumn, ManyToOne, OneToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';
import { Client } from '../../clients/entities/client.entity';
import { Provider } from '../../providers/entities/provider.entity';

/**
 * A client's rating of a completed visit.
 *
 * ONE PER RESERVATION, enforced by a unique index rather than by a service
 * check. A review is tied to a visit that actually happened, which is what
 * makes the rating on a provider's page mean something: there is no way to
 * post one without having been charged for an appointment the provider marked
 * completed.
 *
 * `providerId` is denormalised off the reservation on purpose. Every read of
 * this table is "all reviews for this provider" — the public profile
 * aggregate and the review list — and joining through reservations for the
 * one field they filter on would make the hottest public query pay for a join
 * it does not otherwise need.
 *
 * `hiddenAt` rather than a delete: a public free-text field with no takedown
 * path is a liability, and a hard delete would silently change a provider's
 * average with no record of why. Hidden rows leave the aggregate and the list
 * but stay auditable.
 */
@Entity('reviews')
@Index(['providerId', 'hiddenAt'])
export class Review extends BaseEntity {
  @OneToOne(() => Reservation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  reservationId: string;

  @ManyToOne(() => Client, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'client_id' })
  client: Client;

  @Column({ type: 'uuid' })
  clientId: string;

  @ManyToOne(() => Provider, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'provider_id' })
  provider: Provider;

  @Column({ type: 'uuid' })
  providerId: string;

  /** 1–5. Constrained in the database as well as the DTO. */
  @Column({ type: 'smallint' })
  rating: number;

  /** Optional free text. Null and empty are both "rating only". */
  @Column({ type: 'text', nullable: true })
  comment: string | null;

  /** Set by an admin takedown. Non-null means excluded from every public read. */
  @Column({ type: 'timestamptz', nullable: true })
  hiddenAt: Date | null;
}
