import { Inject, Injectable } from '@nestjs/common';
import {
  SMS_PROVIDER,
  SmsProvider,
} from '../../common/interfaces/sms-provider.interface';

/**
 * The single facade every other module calls to send a notification, so no
 * feature module ever talks to the SMS gateway (or the queue) directly. Phase 5
 * only needs the OTP path; Phase 10 swaps the inline dispatch here for a BullMQ
 * enqueue and Phase 13 adds the bilingual, recipient-bound template methods
 * (which will inject NotificationRepository to write the audit row) — because
 * callers depend on this service's method signatures, none of those later
 * changes reach a call site.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(SMS_PROVIDER) private readonly smsProvider: SmsProvider,
  ) {}

  /**
   * Dispatches the login OTP. Deliberately does NOT persist a Notification row:
   * at OTP-request time the Client/Provider record doesn't exist yet (first
   * verification is what creates it), so there is no recipientId to log
   * against — and the notifications table requires one. `lang` is accepted for
   * signature stability; the mock provider ignores it and Phase 13's real
   * adapter will use it to pick the SMS copy language.
   */
  async sendOtp(phone: string, code: string, _lang: string): Promise<void> {
    await this.smsProvider.sendOtp(phone, code);
  }
}
