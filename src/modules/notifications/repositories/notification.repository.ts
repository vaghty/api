import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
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

  /**
   * How many of this recipient's notifications are unread (B8).
   *
   * Runs against `IDX_notifications_unread`, a partial index over exactly
   * this predicate — read rows are not in it at all, so the cost of the
   * count tracks the size of the backlog rather than the size of the log.
   * That matters because this is the single most frequently executed query
   * the notifications table serves: it is behind the bell badge, and the
   * bell badge is on every screen of the provider app.
   */
  countUnread(
    recipientType: AuthSubjectType,
    recipientId: string,
  ): Promise<number> {
    return this.repo.countBy({
      recipientType,
      recipientId,
      readAt: IsNull(),
    });
  }

  /**
   * Mark this recipient's notifications read, and return how many actually
   * changed (B8).
   *
   * `ids` omitted means "mark everything read" — the bell's «همه را خوانده‌ام».
   *
   * Two properties are load-bearing:
   *
   * 1. The recipient is ALWAYS part of the WHERE clause, never merely
   *    checked beforehand. A caller cannot mark someone else's notification
   *    read even by passing its id — it simply matches no row. Ownership
   *    that lives in the query cannot be forgotten by a future caller the
   *    way a preceding `if` can.
   * 2. `readAt IS NULL` makes this idempotent AND truthful: re-marking an
   *    already-read notification does not move its timestamp, so "when did
   *    they first see this" survives a client that retries.
   */
  async markRead(
    recipientType: AuthSubjectType,
    recipientId: string,
    ids?: readonly string[],
  ): Promise<number> {
    if (ids && ids.length === 0) {
      // An explicit empty list is a request to change nothing, and is
      // answered without a round trip. Falling through would build
      // `IN ()`, which is a syntax error in Postgres and which TypeORM
      // papers over by matching nothing — the same outcome, arrived at by
      // accident.
      return 0;
    }

    const result = await this.repo.update(
      {
        recipientType,
        recipientId,
        readAt: IsNull(),
        ...(ids ? { id: In([...ids]) } : {}),
      },
      { readAt: new Date() },
    );
    return result.affected ?? 0;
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
