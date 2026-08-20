import { I18nService } from 'nestjs-i18n';
import { Language, NotificationTemplate } from '../../common/enums';

/**
 * Compile-time map from template -> its required params. Rendering
 * reservation_confirmed without counterpartPhone is a TYPE error, not a
 * runtime "undefined" in a customer's SMS. The actual copy lives in
 * src/i18n/{en,fa}/sms.json (one key per NotificationTemplate value) — this
 * file only declares shapes, never strings.
 *
 * This is the contract every NotificationsService.notify() call is checked
 * against. Once a value is written to Notification.payload (a jsonb column)
 * the type information is gone — the SMS queue processor reads it back as
 * plain Record<string, unknown> and casts, trusting that notify() was the
 * only writer. Keep it that way: no other code path should ever insert a
 * Notification row directly.
 */
export interface SmsTemplateParams {
  [NotificationTemplate.OTP_CODE]: { code: string };
  [NotificationTemplate.RESERVATION_CONFIRMED]: {
    providerName: string;
    time: string;
    counterpartPhone: string;
  };
  [NotificationTemplate.RESERVATION_CANCELLED]: {
    time: string;
    detail: string;
  };
  [NotificationTemplate.REMINDER_24H]: { providerName: string; time: string };
  [NotificationTemplate.REMINDER_2H]: { providerName: string; time: string };
  [NotificationTemplate.PROVIDER_REMINDER_24H]: {
    clientName: string;
    time: string;
  };
  [NotificationTemplate.PROVIDER_REMINDER_2H]: {
    clientName: string;
    time: string;
  };
  [NotificationTemplate.PAYOUT_SENT]: {
    periodStart: string;
    periodEnd: string;
    amount: string;
  };
  [NotificationTemplate.PROVIDER_APPROVED]: { profileUrl: string };
  [NotificationTemplate.NO_SHOW_RECORDED]: { time: string };
  [NotificationTemplate.PAYMENT_ISSUE_APOLOGY]: Record<string, never>;
  [NotificationTemplate.SETTLEMENT_REQUESTED]: {
    providerName: string;
    amount: string;
    payUrl: string;
  };
}

/**
 * Renders one template in one language from typed params. `lang` is always
 * an explicit argument, never resolved from the current HTTP request — SMS
 * is sent from queue processors that have no request context (see
 * common/enums Language doc comment). Callers pass whichever language is
 * live right now for the recipient (SmsProcessor re-reads it at send time).
 */
export function renderSms<T extends NotificationTemplate>(
  i18n: I18nService,
  template: T,
  lang: Language,
  params: SmsTemplateParams[T],
): string {
  return i18n.translate(`sms.${template}`, { lang, args: params });
}
