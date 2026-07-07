import { Injectable, Logger } from '@nestjs/common';
import { SmsProvider } from '../../../common/interfaces/sms-provider.interface';

/**
 * Development/test SmsProvider: instead of hitting a real gateway it logs the
 * message, so the whole OTP + notification flow is exercisable with zero
 * external accounts. The OTP E2E flow reads codes straight from these log
 * lines. Bound to SMS_PROVIDER whenever SMS_PROVIDER=mock; Phase 13 adds the
 * KavenegarSmsProvider and a config-driven binding — no call site changes.
 */
@Injectable()
export class MockSmsProvider implements SmsProvider {
  private readonly logger = new Logger(MockSmsProvider.name);

  async sendOtp(phone: string, code: string): Promise<void> {
    this.logger.log(
      `[MOCK SMS to ${phone}]: your verification code is ${code}`,
    );
  }

  async sendTemplate(
    phone: string,
    template: string,
    params: Record<string, string>,
  ): Promise<void> {
    this.logger.log(
      `[MOCK SMS to ${phone}]: template=${template} params=${JSON.stringify(params)}`,
    );
  }
}
