import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { DateTime } from 'luxon';
import { QUEUES } from '../queue.constants';
import { ReservationRepository } from '../../reservations/repositories/reservation.repository';
import { NotificationRepository } from '../../notifications/repositories/notification.repository';
import { SmsProducer } from '../producers/sms.producer';
import { TEHRAN_ZONE } from '../../providers/utils/tehran-schedule.util';
import {
  AuthSubjectType,
  NotificationTemplate,
  ReservationStatus,
} from '../../../common/enums';

interface ReminderJobData {
  reservationId: string;
  kind: 't24' | 't2';
}

/**
 * Fires a T-24h or T-2h reminder for a still-confirmed reservation. Reminder
 * jobs are also explicitly removed on cancel/reschedule (RemindersProducer),
 * so this status check is belt-and-braces for the rare case a job is
 * already in flight when a cancellation lands.
 */
@Processor(QUEUES.REMINDERS)
export class RemindersProcessor extends WorkerHost {
  constructor(
    private readonly reservationRepository: ReservationRepository,
    private readonly notificationRepository: NotificationRepository,
    private readonly smsProducer: SmsProducer,
  ) {
    super();
  }

  async process(job: Job<ReminderJobData>): Promise<void> {
    const { reservationId, kind } = job.data;
    const reservation =
      await this.reservationRepository.findByIdWithDetails(reservationId);
    if (!reservation || reservation.status !== ReservationStatus.CONFIRMED) {
      return;
    }

    const template =
      kind === 't24'
        ? NotificationTemplate.REMINDER_24H
        : NotificationTemplate.REMINDER_2H;

    // Presentation-edge Tehran conversion only (docs/roadmap.md §C.2) — the
    // surrounding SMS copy already says "tomorrow"/"today", so the template
    // only needs the hour:minute, not the date.
    const time = DateTime.fromJSDate(reservation.startTime, { zone: 'utc' })
      .setZone(TEHRAN_ZONE)
      .toFormat('HH:mm');

    const notification = await this.notificationRepository.insertPending({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: reservation.clientId,
      template,
      payload: { providerName: reservation.provider.displayName, time },
    });
    await this.smsProducer.enqueue(notification.id);
  }
}
