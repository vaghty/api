import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KavenegarApi, kavenegar } from 'kavenegar';
import { SmsProvider } from '../../../common/interfaces/sms-provider.interface';
import { Language } from '../../../common/enums';
import {
  toLocalIranFormat,
  maskPhoneForLog,
} from '../../../common/utils/phone.util';

const REQUEST_TIMEOUT_MS = 5_000;

/**
 * Reference SmsProvider implementation for docs/roadmap.md §13.3 — wraps the
 * official `kavenegar` npm SDK (github.com/KaveNegar/kavenegar-examples-node)
 * rather than hand-rolling the REST calls. Bound behind SMS_PROVIDER only when
 * SMS_PROVIDER=kavenegar (notifications.module.ts); MockSmsProvider is the
 * dev/test default. Config is read lazily inside each method rather than the
 * constructor — this class is registered as a plain provider regardless of
 * which one the module's factory ends up selecting, so a constructor-time
 * getOrThrow on KAVENEGAR_API_KEY would crash boot even when SMS_PROVIDER=mock.
 * The Joi rule in config/validation.schema.ts guarantees the key/sender/
 * template exist by the time these methods actually run (i.e. once this
 * provider is genuinely selected). Mirrors ZarinpalPaymentProvider's identical
 * pattern.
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

  /**
   * Optional: `sender` is an optional parameter of sms/send, and Kavenegar
   * routes on the account's default line when it is omitted. Returns undefined
   * for an unset OR empty-string KAVENEGAR_SENDER so the key is dropped from
   * the payload entirely — passing `sender: ''` would be sending a blank line
   * number, which is not the same thing as not asking for one.
   */
  private sender(): string | undefined {
    return this.config.get<string>('sms.kavenegarSender') || undefined;
  }

  private otpTemplate(): string {
    return this.config.getOrThrow<string>('sms.kavenegarOtpTemplate');
  }

  /** Lazy for the same reason as the getters above — the SDK client is only ever built once a method that needs the API key actually runs. */
  private client(): kavenegar.KavenegarInstance {
    return KavenegarApi({ apikey: this.apiKey() });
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
    const { status, message } = await this.call((cb) =>
      this.client().VerifyLookup(
        { receptor, token: code, template: this.otpTemplate() },
        cb,
      ),
    );
    this.assertSuccess(
      status,
      message,
      `OTP lookup send to ${maskPhoneForLog(phone)}`,
    );
  }

  /** Regular Send API: `params.body` is the already-rendered text from SmsProcessor's renderSms() call — this adapter never renders copy itself. */
  async sendTemplate(
    phone: string,
    _template: string,
    params: Record<string, string>,
  ): Promise<void> {
    const receptor = toLocalIranFormat(phone);
    const sender = this.sender();
    const { status, message } = await this.call((cb) =>
      this.client().Send(
        {
          receptor,
          message: params.body,
          // Spread rather than `sender: this.sender()`: the SDK form-encodes
          // with querystring.stringify, which turns an explicit `undefined`
          // into `sender=` (an empty line number) instead of dropping it.
          ...(sender ? { sender } : {}),
        },
        cb,
      ),
    );
    this.assertSuccess(
      status,
      message,
      `template send to ${maskPhoneForLog(phone)}`,
    );
  }

  /** Kavenegar's own success signal is return.status === 200 (the SDK surfaces it as the callback's `status` arg) — checked uniformly for both endpoints. */
  private assertSuccess(
    status: number | undefined,
    message: string | undefined,
    context: string,
  ): void {
    if (status !== 200) {
      throw new Error(
        `Kavenegar ${context} failed: status=${String(status)} message=${message ?? 'unknown'}`,
      );
    }
    this.logger.log(`Kavenegar ${context} succeeded`);
  }

  /**
   * Promisifies the SDK's `(entries, status, message)` callback — both
   * VerifyLookup and Send share that shape — and enforces our own timeout:
   * the SDK issues a raw `https.request` with no timeout of its own, so a
   * stalled connection would otherwise hang indefinitely. On a network error
   * the SDK's callback collapses to a single argument (just `entries`, with
   * `status`/`message` left `undefined`); assertSuccess() already treats any
   * non-200 `status` as failure, so that shape surfaces as an error correctly
   * without special-casing it here. Never logs the OTP code or message body —
   * only a masked phone (+98…last4) + outcome (docs/roadmap.md §G log
   * redaction).
   */
  private call(
    invoke: (
      cb: (entries: unknown, status: number, message: string) => void,
    ) => void,
  ): Promise<{ status: number | undefined; message: string | undefined }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Kavenegar request timed out')),
        REQUEST_TIMEOUT_MS,
      );
      invoke((_entries, status, message) => {
        clearTimeout(timer);
        resolve({ status, message });
      });
    });
  }
}
