import {
  Entity,
  Column,
  OneToOne,
  JoinColumn,
  ManyToOne,
  Index,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Reservation } from './reservation.entity';
import { Client } from '../../clients/entities/client.entity';
import { Admin } from '../../admin/entities/admin.entity';
import { DisputeStatus, DisputeResolution } from '../../../common/enums';

/**
 * A client contesting a no_show_client outcome. At most one per reservation
 * (unique index) — a re-dispute after resolution would be a new conversation
 * with the admin, not modeled here for v1. Deleting a reservation with a
 * dispute attached is blocked (RESTRICT), same reasoning as Payment: this is
 * a record you want the database to refuse to lose, not one to cascade away.
 */
@Entity('disputes')
export class Dispute extends BaseEntity {
  @OneToOne(() => Reservation, (reservation) => reservation.dispute, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'reservation_id' })
  reservation: Reservation;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  reservationId: string;

  @ManyToOne(() => Client, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'raised_by_client_id' })
  raisedByClient: Client;

  @Column({ type: 'uuid' })
  raisedByClientId: string;

  @Column({ type: 'text' })
  reason: string;

  @Index()
  @Column({ type: 'enum', enum: DisputeStatus, default: DisputeStatus.OPEN })
  status: DisputeStatus;

  @Column({ type: 'enum', enum: DisputeResolution, nullable: true })
  resolution: DisputeResolution | null;

  /** SET NULL, not RESTRICT: losing track of *who* resolved a dispute if an admin account is ever removed is acceptable; losing the dispute record itself is not. */
  @ManyToOne(() => Admin, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'resolved_by_admin_id' })
  resolvedByAdmin: Admin | null;

  @Column({ type: 'uuid', nullable: true })
  resolvedByAdminId: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  resolvedAt: Date | null;

  /** Free-text context the admin optionally records alongside the resolution (PATCH /admin/disputes/:id/resolve's `note`). */
  @Column({ type: 'text', nullable: true })
  resolutionNote: string | null;
}
