import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentProvider } from '../../../common/interfaces/payment-provider.interface';
import { toGatewayAmount } from '../currency.util';

const REQUEST_TIMEOUT_MS = 5_000;

const HOSTS = {
  sandbox: {
    api: 'https://sandbox.zarinpal.com/pg/v4/payment',
    startPay: 'https://sandbox.zarinpal.com/pg/StartPay',
  },
  production: {
    api: 'https://api.zarinpal.com/pg/v4/payment',
    startPay: 'https://www.zarinpal.com/pg/StartPay',
  },
};

/** Zarinpal verify() codes that are documented as server-side/transient rather than a genuine decline — worth a retry, not a hard failure. */
const TRANSIENT_VERIFY_CODES = new Set<number>([-52]);

interface ZarinpalRequestResponse {
  data?: { code?: number; message?: string; authority?: string };
  errors?: unknown;
}

interface ZarinpalVerifyResponse {
  data?: { code?: number; ref_id?: number | string; message?: string };
  errors?: unknown;
}

/**
 * Reference PaymentProvider implementation for docs/roadmap.md §12.2 —
 * Zarinpal's v4 JSON REST API. Bound behind PAYMENT_PROVIDER only when
 * PAYMENT_PROVIDER=zarinpal (payments.module.ts); MockPaymentProvider is the
 * dev/test default. Config is read lazily inside each method rather than the
 * constructor: this class is registered as a plain provider regardless of
 * which one the module's factory ends up selecting, so a constructor-time
 * getOrThrow on ZARINPAL_MERCHANT_ID would crash boot even when
 * PAYMENT_PROVIDER=mock. The Joi rule in config/validation.schema.ts
 * guarantees the merchant id exists by the time these methods actually run
 * (i.e. once this provider is genuinely selected).
 */
@Injectable()
export class ZarinpalPaymentProvider implements PaymentProvider {
  private readonly logger = new Logger(ZarinpalPaymentProvider.name);

  constructor(private readonly config: ConfigService) {}

  private hosts() {
    const sandbox = this.config.getOrThrow<boolean>('payment.zarinpalSandbox');
    return sandbox ? HOSTS.sandbox : HOSTS.production;
  }

  private merchantId(): string {
    return this.config.getOrThrow<string>('payment.zarinpalMerchantId');
  }

  private currencyUnit(): 'IRR' | 'TMN' {
    return this.config.getOrThrow<'IRR' | 'TMN'>('currency.unit');
  }

  async createSession(input: {
    amount: number;
    reservationId: string;
    callbackUrl: string;
    description: string;
  }): Promise<{ authority: string; redirectUrl: string }> {
    const gatewayAmount = toGatewayAmount(input.amount, this.currencyUnit());
    const body = {
      merchant_id: this.merchantId(),
      amount: gatewayAmount,
      callback_url: input.callbackUrl,
      description: input.description,
      metadata: { reservation_id: input.reservationId },
    };

    this.logger.log(
      `Requesting Zarinpal payment session: reservationId=${input.reservationId} amount=${gatewayAmount}${this.currencyUnit()}`,
    );

    const json = await this.post<ZarinpalRequestResponse>(
      `${this.hosts().api}/request.json`,
      body,
    );
    const code = json.data?.code;
    const authority = json.data?.authority;
    if (code !== 100 || !authority) {
      throw new Error(
        `Zarinpal payment request failed: code=${String(code)} message=${json.data?.message ?? 'unknown'}`,
      );
    }

    return {
      authority,
      redirectUrl: `${this.hosts().startPay}/${authority}`,
    };
  }

  async verify(input: {
    authority: string;
    amount: number;
  }): Promise<{ ok: boolean; refId?: string; transient?: boolean }> {
    const body = {
      merchant_id: this.merchantId(),
      amount: toGatewayAmount(input.amount, this.currencyUnit()),
      authority: input.authority,
    };

    let json: ZarinpalVerifyResponse;
    try {
      json = await this.post<ZarinpalVerifyResponse>(
        `${this.hosts().api}/verify.json`,
        body,
      );
    } catch (error) {
      // Network error, timeout, or non-2xx/5xx from post() below — the
      // gateway's own failure, not a decline, so it's worth a retry rather
      // than telling the client their payment failed outright.
      this.logger.warn(
        `Zarinpal verify request failed for authority=${input.authority}: ${(error as Error).message}`,
      );
      return { ok: false, transient: true };
    }

    const code = json.data?.code;
    this.logger.log(
      `Zarinpal verify authority=${input.authority} code=${String(code)}`,
    );

    if (typeof code !== 'number') {
      // Malformed/unexpected response shape — never let this escape as a
      // raw TypeError; treat it as a failure worth a human's attention via
      // the hard-failure path (PAYMENT_VERIFY_FAILED), not a silent retry
      // loop against a gateway that isn't answering sensibly.
      this.logger.warn(
        `Zarinpal verify returned an unexpected response shape for authority=${input.authority}: ${JSON.stringify(json)}`,
      );
      return { ok: false };
    }

    // 100 = newly verified; 101 = already verified by an earlier call for
    // the SAME authority — both are success. Treating 101 as a failure
    // would break idempotent re-verification (docs/roadmap.md §12.2).
    if (code === 100 || code === 101) {
      return { ok: true, refId: String(json.data?.ref_id ?? input.authority) };
    }

    if (TRANSIENT_VERIFY_CODES.has(code)) {
      return { ok: false, transient: true };
    }

    return { ok: false };
  }

  /** POST helper: JSON body, 5s timeout, throws on network error / timeout / 5xx so callers can classify those as transient. Never logs card data — none ever transits our servers. */
  private async post<T>(url: string, body: unknown): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (response.status >= 500) {
        throw new Error(`Zarinpal HTTP ${response.status}`);
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timeout);
    }
  }
}
