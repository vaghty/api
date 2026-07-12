import { Inject, Injectable } from '@nestjs/common';
import {
  SMS_PROVIDER,
  SmsProvider,
} from '../../common/interfaces/sms-provider.interface';
import { AuthSubjectType, Language, NotificationTemplate } from '../../common/enums';
import { NotificationRepository } from './repositories/notification.repository';
import { SmsProducer } from '../queue/producers/sms.producer';
import { SmsTemplateParams } from './sms-templates';

/**
 * The single facade every other module calls to send a notification, so no
 * feature module ever talks to the SMS gateway or the queue directly.
 *
 * `notify()` is the general path: it writes the Notification audit row and
 * enqueues the send, typed against SmsTemplateParams so a call site missing
 * a required param is a compile error, not a customer receiving a broken
 * SMS. `sendOtp()` stays a separate, special-cased path: at OTP-request time
 * the Client/Provider row doesn't exist yet (first verification creates it),
 * so there's no recipientId to log a Notification row against — it goes
 * straight to the SMS_PROVIDER, unqueued and unaudited, exactly as before.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(SMS_PROVIDER) private readonly smsProvider: SmsProvider,
    private readonly notificationRepository: NotificationRepository,
    private readonly smsProducer: SmsProducer,
  ) {}

  async sendOtp(phone: string, code: string, lang: Language): Promise<void> {
    await this.smsProvider.sendOtp(phone, code, lang);
  }

  /**
   * Persists the audit row, then enqueues the render+send. Rendering itself
   * happens later, inside SmsProcessor, using whatever `preferredLang` the
   * recipient has AT SEND TIME — not the language `params` happened to be
   * built in — so a recipient who switches language between enqueue and
   * send still gets the new one (docs/roadmap.md §13.2).
   */
  async notify<T extends NotificationTemplate>(input: {
    recipientType: AuthSubjectType;
    recipientId: string;
    template: T;
    params: SmsTemplateParams[T];
  }): Promise<void> {
    const notification = await this.notificationRepository.insertPending({
      recipientType: input.recipientType,
      recipientId: input.recipientId,
      template: input.template,
      // Type safety ends here by construction: payload is jsonb, so the
      // compile-time guarantee from SmsTemplateParams[T] above is exactly
      // what protects this write — nothing downstream re-checks the shape.
      payload: input.params as Record<string, unknown>,
    });
    await this.smsProducer.enqueue(notification.id);
  }
}
