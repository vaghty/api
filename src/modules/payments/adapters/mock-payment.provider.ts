import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PaymentProvider } from '../../../common/interfaces/payment-provider.interface';

/**
 * Development/test PaymentProvider that simulates a gateway entirely
 * in-process, so the full hold → confirm → callback → verify checkout loop is
 * drivable without a Zarinpal account. createSession hands back a redirectUrl
 * pointing straight at our own mock callback with Status=OK, so a test can
 * just "follow the redirect" to complete a payment. verify succeeds only for
 * authorities this instance issued (an unknown authority is a failure, not a
 * silent success). Bound whenever PAYMENT_PROVIDER=mock; Phase 12 adds the
 * real ZarinpalPaymentProvider behind the same interface.
 */
@Injectable()
export class MockPaymentProvider implements PaymentProvider {
  private readonly baseUrl: string;

  /** Authorities this instance minted — the set verify() will accept. */
  private readonly issued = new Set<string>();
  /** Test-forced outcomes keyed by authority (see the __force* hooks). */
  private readonly forcedTransient = new Set<string>();
  private readonly forcedHardFailure = new Set<string>();

  constructor(config: ConfigService) {
    this.baseUrl = config.get<string>(
      'uploads.publicBaseUrl',
      'http://localhost:3000',
    );
  }

  async createSession(_input: {
    amount: number;
    reservationId: string;
    callbackUrl: string;
    description: string;
  }): Promise<{ authority: string; redirectUrl: string }> {
    const authority = `MOCK-${randomUUID()}`;
    this.issued.add(authority);
    const redirectUrl =
      `${this.baseUrl}/api/v1/payments/callback/mock` +
      `?Authority=${encodeURIComponent(authority)}&Status=OK`;
    return { authority, redirectUrl };
  }

  async verify(input: {
    authority: string;
    amount: number;
  }): Promise<{ ok: boolean; refId?: string; transient?: boolean }> {
    // Forced outcomes let tests exercise the retry (transient) and hard-fail
    // branches of the payment-verification flow deterministically.
    if (this.forcedTransient.has(input.authority)) {
      return { ok: false, transient: true };
    }
    if (this.forcedHardFailure.has(input.authority)) {
      return { ok: false };
    }
    if (this.issued.has(input.authority)) {
      return { ok: true, refId: `MOCKREF-${input.authority}` };
    }
    // Never-issued authority (e.g. a forged callback) → non-transient failure.
    return { ok: false };
  }

  /** Test hook: make verify() return a transient (retryable) failure for this authority. */
  __forceTransientFailure(authority: string): void {
    this.forcedTransient.add(authority);
  }

  /** Test hook: make verify() return a hard (non-retryable) failure for this authority. */
  __forceHardFailure(authority: string): void {
    this.forcedHardFailure.add(authority);
  }

  /** Test hook: clear all issued/forced state between test cases. */
  __reset(): void {
    this.issued.clear();
    this.forcedTransient.clear();
    this.forcedHardFailure.clear();
  }
}
