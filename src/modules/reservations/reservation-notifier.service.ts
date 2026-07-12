import { Injectable } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import { DateTime } from 'luxon';
import { NotificationsService } from '../notifications/notifications.service';
import { TEHRAN_ZONE } from '../providers/utils/tehran-schedule.util';
import { Reservation } from './entities/reservation.entity';
import {
  AuthSubjectType,
  Language,
  NotificationTemplate,
} from '../../common/enums';

/**
 * The reservation-domain half of notification-sending: builds the
 * reservation-specific payloads (Tehran-local time formatting, the dual
 * client+provider contact-exchange swap, the rebook-free note) and hands
 * them to NotificationsService.notify() — the generic facade that owns
 * actually persisting the audit row and enqueueing the send. Kept as its own
 * small, module-internal collaborator rather than folded into
 * ReservationsService so this payload/i18n construction stays isolated and
 * reusable, and so ReservationsService itself never touches notifications
 * plumbing directly.
 */
@Injectable()
export class ReservationNotifier {
  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly i18n: I18nService,
  ) {}

  /**
   * `rebookFreeLang` is present only for a provider-initiated cancellation
   * notifying the client — the rebook-free note, translated into the
   * recipient's language now (enqueue time) rather than at send time. This
   * is a deliberate, documented simplification versus the outer template
   * (which SmsProcessor always re-resolves at send time): the note is a
   * short-lived operational aside, and re-resolving it would require the
   * bilingual registry to support a nested translation inside one param,
   * which isn't worth the complexity for this one aside.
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
    await this.notificationsService.notify({
      recipientType: params.recipientType,
      recipientId: params.recipientId,
      template: NotificationTemplate.RESERVATION_CANCELLED,
      params: { time: this.formatTehranTime(params.startTimeUtc), detail },
    });
  }

  /** Lets the client know a no-show was recorded against them, so they know to dispute it if they disagree (docs/uranium.md §6). */
  async notifyNoShow(clientId: string, startTimeUtc: Date): Promise<void> {
    await this.notificationsService.notify({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: clientId,
      template: NotificationTemplate.NO_SHOW_RECORDED,
      params: { time: this.formatTehranTime(startTimeUtc) },
    });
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

    await this.notificationsService.notify({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: reservation.clientId,
      template: NotificationTemplate.RESERVATION_CONFIRMED,
      params: {
        providerName: reservation.provider.displayName,
        time,
        counterpartPhone: reservation.provider.phone,
      },
    });

    await this.notificationsService.notify({
      recipientType: AuthSubjectType.PROVIDER,
      recipientId: reservation.providerId,
      template: NotificationTemplate.RESERVATION_CONFIRMED,
      params: {
        providerName: reservation.client.name ?? reservation.client.phone,
        time,
        counterpartPhone: reservation.client.phone,
      },
    });
  }

  /** The "paid but the slot was lost" edge case (docs/roadmap.md §12.5) — payment stays succeeded, but the client needs to know a human will follow up rather than silently losing money for a booking that no longer exists. */
  async notifyPaymentIssue(clientId: string): Promise<void> {
    await this.notificationsService.notify({
      recipientType: AuthSubjectType.CLIENT,
      recipientId: clientId,
      template: NotificationTemplate.PAYMENT_ISSUE_APOLOGY,
      params: {},
    });
  }

  private formatTehranTime(utc: Date): string {
    return DateTime.fromJSDate(utc, { zone: 'utc' })
      .setZone(TEHRAN_ZONE)
      .toFormat('yyyy/MM/dd HH:mm');
  }
}
