import { Injectable } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import { DateTime } from 'luxon';
import { NotificationRepository } from '../notifications/repositories/notification.repository';
import { SmsProducer } from '../queue/producers/sms.producer';
import { TEHRAN_ZONE } from '../providers/utils/tehran-schedule.util';
import { Reservation } from './entities/reservation.entity';
import {
  AuthSubjectType,
  Language,
  NotificationTemplate,
} from '../../common/enums';

/**
 * Builds and enqueues the reservation-lifecycle notifications that don't yet
 * have a home in NotificationsService (its templated `notify()` method is
 * Phase 13 work — see that service's own header comment). Kept as its own
 * small, module-internal collaborator rather than folded into
 * ReservationsService so the (non-trivial) payload/i18n construction stays
 * isolated and reusable.
 */
@Injectable()
export class ReservationNotifier {
  constructor(
    private readonly notificationRepository: NotificationRepository,
    private readonly smsProducer: SmsProducer,
    private readonly i18n: I18nService,
  ) {}

  /**
   * `rebookFreeLang` is present only for a provider-initiated cancellation
   * notifying the client — the rebook-free note, translated into the
   * recipient's language now (enqueue time) rather than at send time. This
   * is a deliberate, documented simplification versus the outer template
   * (which SmsProcessor always re-resolves at send time): the note is a
   * short-lived operational aside, and re-resolving it would require
   * threading a translation instruction through the payload/processor
   * boundary for a case Phase 13's real bilingual registry will subsume.
   */
  async notifyCancellation(params: {
    recipientType: AuthSubjectType.CLIENT | AuthSubjectType.PROVIDER;
    recipientId: string;
    startTimeUtc: Date;
    rebookFreeLang?: Language;
  }): Promise<void> {
    const detail = params.rebookFreeLang
      ? this.i18n.translate('common.rebookFree', {
          lang: params.rebookFreeLang,
        })
      : '';
    const notification = await this.notificationRepository.insertPending({
      recipientType: params.recipientType,
      recipientId: params.recipientId,
      template: NotificationTemplate.RESERVATION_CANCELLED,
      payload: { time: this.formatTehranTime(params.startTimeUtc), detail },
    });
    await this.smsProducer.enqueue(notification.id);
  }

  /** Lets the client know a no-show was recorded against them, so they know to dispute it if they disagree (docs/uranium.md §6). */
  async notifyNoShow(clientId: string, startTimeUtc: Date): Promise<void> {
    const notification = await this.notificationRepository.insertPending({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: clientId,
      template: NotificationTemplate.NO_SHOW_RECORDED,
      payload: { time: this.formatTehranTime(startTimeUtc) },
    });
    await this.smsProducer.enqueue(notification.id);
  }

  /**
   * The contact-exchange moment (docs/uranium.md §4/§12): once a payment
   * verifies, each party gets an SMS with the OTHER party's phone number.
   * `reservation` must be loaded with `client`/`provider` relations (e.g. via
   * ReservationRepository.findByIdWithDetails) — both are read here. Both
   * sides reuse the SAME `reservation_confirmed` template/placeholder shape;
   * the renderer does plain key substitution against whatever payload is
   * given, so for the provider's copy `providerName` carries the CLIENT's
   * label instead (their name if set, otherwise their phone) rather than
   * literally the provider's own name.
   */
  async notifyConfirmed(reservation: Reservation): Promise<void> {
    const time = this.formatTehranTime(reservation.startTime);

    const toClient = await this.notificationRepository.insertPending({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: reservation.clientId,
      template: NotificationTemplate.RESERVATION_CONFIRMED,
      payload: {
        providerName: reservation.provider.displayName,
        time,
        counterpartPhone: reservation.provider.phone,
      },
    });
    await this.smsProducer.enqueue(toClient.id);

    const toProvider = await this.notificationRepository.insertPending({
      recipientType: AuthSubjectType.PROVIDER,
      recipientId: reservation.providerId,
      template: NotificationTemplate.RESERVATION_CONFIRMED,
      payload: {
        providerName: reservation.client.name ?? reservation.client.phone,
        time,
        counterpartPhone: reservation.client.phone,
      },
    });
    await this.smsProducer.enqueue(toProvider.id);
  }

  /** The "paid but the slot was lost" edge case (docs/roadmap.md §12.5) — payment stays succeeded, but the client needs to know a human will follow up rather than silently losing money for a booking that no longer exists. */
  async notifyPaymentIssue(clientId: string): Promise<void> {
    const notification = await this.notificationRepository.insertPending({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: clientId,
      template: NotificationTemplate.PAYMENT_ISSUE_APOLOGY,
      payload: {},
    });
    await this.smsProducer.enqueue(notification.id);
  }

  private formatTehranTime(utc: Date): string {
    return DateTime.fromJSDate(utc, { zone: 'utc' })
      .setZone(TEHRAN_ZONE)
      .toFormat('yyyy/MM/dd HH:mm');
  }
}
