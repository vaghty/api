import { Entity, Column, Index, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from '../../reservations/entities/reservation.entity';

/**
 * The entire identity of a client is a verified phone number — no password,
 * no required email. `phone` is E.164 format (e.g. +989123456789).
 */
@Entity('clients')
export class Client extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  @Column({ type: 'timestamptz', nullable: true })
  phoneVerifiedAt: Date | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  name: string | null;

  @OneToMany(() => Reservation, (reservation) => reservation.client)
  reservations: Reservation[];
}
