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

  /**
   * When the RECIPIENT read it — deliberately not derivable from `status`.
   *
   * `status` is delivery: what the SMS gateway did with the message. `readAt`
   * is the provider opening their bell. They are independent facts, and
   * merging them would mean a gateway retry marking an already-read message
   * unread again. Null is the overwhelmingly common case, which is why the
   * index over it is partial.
   */
  @Column({ type: 'timestamptz', nullable: true })
  readAt: Date | null;
}
