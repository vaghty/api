import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SmsProvider } from '../../../common/interfaces/sms-provider.interface';
import { Language } from '../../../common/enums';
import {
  toLocalIranFormat,
  maskPhoneForLog,
} from '../../../common/utils/phone.util';

const REQUEST_TIMEOUT_MS = 5_000;
const API_BASE = 'https://api.kavenegar.com/v1';

interface KavenegarResponse {
  return?: { status?: number; message?: string };
  entries?: unknown;
}

/**
 * Reference SmsProvider implementation for docs/roadmap.md §13.3 — Kavenegar's
 * REST API. Bound behind SMS_PROVIDER only when SMS_PROVIDER=kavenegar
 * (notifications.module.ts); MockSmsProvider is the dev/test default. Config
 * is read lazily inside each method rather than the constructor — this class
 * is registered as a plain provider regardless of which one the module's
 * factory ends up selecting, so a constructor-time getOrThrow on
 * KAVENEGAR_API_KEY would crash boot even when SMS_PROVIDER=mock. The Joi
 * rule in config/validation.schema.ts guarantees the key/sender/template
 * exist by the time these methods actually run (i.e. once this provider is
 * genuinely selected). Mirrors ZarinpalPaymentProvider's identical pattern.
 *
 * The adapter never retries internally (docs/roadmap.md §13.3: "one retry
 * owner") — a thrown error here is caught by SmsProcessor, which is the
 * queue's own retry/backoff boundary.
 */
@Injectable()
export class KavenegarSmsProvider implements SmsProvider {
  private readonly logger = new Logger(KavenegarSmsProvider.name);

  constructor(private readonly config: ConfigService) {}

  private apiKey(): string {
    return this.config.getOrThrow<string>('sms.kavenegarApiKey');
  }

  private sender(): string {
    return this.config.getOrThrow<string>('sms.kavenegarSender');
  }

  private otpTemplate(): string {
    return this.config.getOrThrow<string>('sms.kavenegarOtpTemplate');
  }

  /**
   * Kavenegar's Verify/Lookup API: a template pre-registered in the
   * Kavenegar panel is rendered server-side with `token` substituted in —
   * we never send a client-rendered OTP body. This is deliberately more
   * reliable than a regular SMS for a login code: lookup-template messages
   * are exempt from the promotional-SMS blocking many Iranian numbers opt
   * into. `lang` is accepted for interface stability but unused here: doing
   * this properly would mean registering a second Kavenegar template for
   * English and picking between them, which is a real Kavenegar feature but
   * out of v1 scope (docs/roadmap.md §13 — only one OTP_TEMPLATE is
   * configured).
   */
  async sendOtp(phone: string, code: string, _lang: Language): Promise<void> {
    const receptor = toLocalIranFormat(phone);
    const query = new URLSearchParams({
      receptor,
      token: code,
      template: this.otpTemplate(),
    });

    const json = await this.get<KavenegarResponse>(
      `${API_BASE}/${this.apiKey()}/verify/lookup.json?${query.toString()}`,
    );
    this.assertSuccess(json, `OTP lookup send to ${maskPhoneForLog(phone)}`);
  }

  /** Regular Send API: `params.body` is the already-rendered text from SmsProcessor's renderSms() call — this adapter never renders copy itself. */
  async sendTemplate(
    phone: string,
    _template: string,
    params: Record<string, string>,
  ): Promise<void> {
    const receptor = toLocalIranFormat(phone);
    const query = new URLSearchParams({
      receptor,
      sender: this.sender(),
      message: params.body,
    });

    const json = await this.get<KavenegarResponse>(
      `${API_BASE}/${this.apiKey()}/sms/send.json?${query.toString()}`,
    );
    this.assertSuccess(json, `template send to ${maskPhoneForLog(phone)}`);
  }

  /** Kavenegar's own success signal is return.status === 200 (not the HTTP status alone) — checked uniformly for both endpoints. */
  private assertSuccess(json: KavenegarResponse, context: string): void {
    const status = json.return?.status;
    if (status !== 200) {
      throw new Error(
        `Kavenegar ${context} failed: status=${String(status)} message=${json.return?.message ?? 'unknown'}`,
      );
    }
    this.logger.log(`Kavenegar ${context} succeeded`);
  }

  /** GET helper: 5s timeout, throws on network error / timeout / non-2xx so the caller (and ultimately SmsProcessor's retry) treats it as a failed send. Never logs the OTP code or message body — only a masked phone (+98…last4) + outcome (docs/roadmap.md §G log redaction). */
  private async get<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Kavenegar HTTP ${response.status}`);
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timeout);
    }
  }
}
