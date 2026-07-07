import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import {
  AuthSubjectType,
  NotificationChannel,
  NotificationTemplate,
  NotificationStatus,
} from '../../../common/enums';

/**
 * A log of every outbound notification, produced by whatever service action
 * triggered it and consumed by the sms-notifications queue worker. `payload`
 * holds template variables (e.g. { reservationTime, providerName }) rather
 * than a pre-rendered string, so the actual message copy can change without
 * touching historical rows. recipientId is a loose reference (no formal FK)
 * to whichever Client/Provider/Admin table recipientType points at — this is
 * a log, not a financial or security record, so that trade-off is acceptable
 * here in a way it deliberately is not for RefreshToken.
 */
@Entity('notifications')
@Index(['recipientType', 'recipientId'])
export class Notification extends BaseEntity {
  @Column({ type: 'enum', enum: AuthSubjectType })
  recipientType: AuthSubjectType;

  @Column({ type: 'uuid' })
  recipientId: string;

  @Column({
    type: 'enum',
    enum: NotificationChannel,
    default: NotificationChannel.SMS,
  })
  channel: NotificationChannel;

  @Column({ type: 'enum', enum: NotificationTemplate })
  template: NotificationTemplate;

  @Column({ type: 'jsonb', default: {} })
  payload: Record<string, unknown>;

  @Index()
  @Column({
    type: 'enum',
    enum: NotificationStatus,
    default: NotificationStatus.PENDING,
  })
  status: NotificationStatus;

  @Column({ type: 'timestamptz', nullable: true })
  sentAt: Date | null;
}
