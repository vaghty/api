export interface SmsProvider {
  sendOtp(phone: string, code: string): Promise<void>;

  sendTemplate(
    phone: string,
    template: string,
    params: Record<string, string>,
  ): Promise<void>;
}

export const SMS_PROVIDER = Symbol('SMS_PROVIDER');
