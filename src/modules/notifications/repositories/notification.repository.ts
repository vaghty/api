import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Notification } from '../entities/notification.entity';
import { AuthSubjectType, NotificationStatus } from '../../../common/enums';

/** Columns a caller must supply to log a new outbound notification; channel/payload fall back to entity defaults. */
type InsertNotificationData = Pick<
  Notification,
  'recipientType' | 'recipientId' | 'template'
> &
  Partial<Pick<Notification, 'channel' | 'payload'>>;

/**
 * The ONLY class allowed to touch TypeORM for the notifications table. This
 * is an audit log of outbound messages, consumed by the sms-notifications
 * queue worker (Phase 10) — it is deliberately NOT the source of truth for
 * message copy (see the entity's own header comment), only for what was
 * sent, to whom, and whether it landed.
 */
@Injectable()
export class NotificationRepository {
  constructor(
    @InjectRepository(Notification)
    private readonly repo: Repository<Notification>,
  ) {}

  private scoped(em?: EntityManager): Repository<Notification> {
    return em ? em.getRepository(Notification) : this.repo;
  }

  /** The sms-notifications queue processor's load-by-id — a notification always exists as a row before its jobId is derived from it. */
  findById(id: string): Promise<Notification | null> {
    return this.repo.findOne({ where: { id } });
  }

  /**
   * Inserts the row BEFORE anything is enqueued — the returned id becomes
   * the SMS job's deterministic jobId (`sms:{notificationId}`), so a
   * notification must exist as a row before it can be queued.
   */
  insertPending(
    data: InsertNotificationData,
    em?: EntityManager,
  ): Promise<Notification> {
    const notification = this.scoped(em).create(data);
    return this.scoped(em).save(notification);
  }

  async markSent(id: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).update(
      { id },
      { status: NotificationStatus.SENT, sentAt: new Date() },
    );
  }

  async markFailed(id: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).update({ id }, { status: NotificationStatus.FAILED });
  }

  /** Ordered newest-first — a recipient's own notification history reads top-down as a timeline. */
  listByRecipientPaged(
    recipientType: AuthSubjectType,
    recipientId: string,
    page: number,
    limit: number,
  ): Promise<[Notification[], number]> {
    return this.repo.findAndCount({
      where: { recipientType, recipientId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }
}
