import { Injectable, Logger } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import { SmsProvider } from '../../../common/interfaces/sms-provider.interface';
import { Language, NotificationTemplate } from '../../../common/enums';
import { renderSms } from '../sms-templates';

/**
 * Development/test SmsProvider: instead of hitting a real gateway it logs the
 * message, so the whole OTP + notification flow is exercisable with zero
 * external accounts. The OTP E2E flow reads codes straight from these log
 * lines. Bound to SMS_PROVIDER whenever SMS_PROVIDER=mock (notifications.module.ts's
 * config-driven factory); KavenegarSmsProvider is the production alternative,
 * selected purely by the SMS_PROVIDER env var — no call site changes.
 */
@Injectable()
export class MockSmsProvider implements SmsProvider {
  private readonly logger = new Logger(MockSmsProvider.name);

  constructor(private readonly i18n: I18nService) {}

  async sendOtp(phone: string, code: string, lang: Language): Promise<void> {
    // Rendered through the same bilingual registry a real send would use, so
    // local dev/testing actually exercises the otp_code i18n key instead of
    // a hardcoded English string.
    const body = renderSms(this.i18n, NotificationTemplate.OTP_CODE, lang, {
      code,
    });
    this.logger.log(`[MOCK SMS to ${phone}]: ${body}`);
  }

  async sendTemplate(
    phone: string,
    _template: string,
    params: Record<string, string>,
  ): Promise<void> {
    // SmsProcessor always passes the already-rendered text as `body` — log
    // it directly rather than the wrapping object for readable dev logs.
    this.logger.log(
      `[MOCK SMS to ${phone}]: ${params.body ?? JSON.stringify(params)}`,
    );
  }
}
