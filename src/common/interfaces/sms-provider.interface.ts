import { Language } from '../enums';

export interface SmsProvider {
  /**
   * `lang` is accepted by every implementation for signature stability, but
   * a real OTP gateway (Kavenegar's Lookup API) may not be able to act on
   * it — see KavenegarSmsProvider's own comment on why.
   */
  sendOtp(phone: string, code: string, lang: Language): Promise<void>;

  sendTemplate(
    phone: string,
    template: string,
    params: Record<string, string>,
  ): Promise<void>;
}

export const SMS_PROVIDER = Symbol('SMS_PROVIDER');
