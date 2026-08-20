import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  GatewayCaptureInput,
  GatewayCaptureResult,
  GatewayInquiryResult,
  GatewayVerifyResult,
  PaymentGatewayPort,
} from '../../../common/interfaces/payment-gateway.port';

/**
 * Development/test PaymentProvider that simulates a gateway entirely
 * in-process, so the full hold → confirm → callback → verify checkout loop is
 * drivable without a Zarinpal account. createSession hands back a redirectUrl
 * pointing straight at our own mock callback with Status=OK, so a test can
 * just "follow the redirect" to complete a payment. verify succeeds only for
 * authorities this instance issued (an unknown authority is a failure, not a
 * silent success).
 *
 * This is NOT throwaway scaffolding. Vandar rejects any callback_url outside
 * a registered domain, so the live gateway is unreachable from a developer
 * machine (docs/vandar.md §3.1) — the mock is the only way most of the team
 * can run the booking flow at all, and it stays a first-class adapter.
 */
@Injectable()
export class MockPaymentProvider implements PaymentGatewayPort {
  private readonly baseUrl: string;

  /** References this instance minted, with the amount each was opened for. */
  private readonly issued = new Map<string, number>();
  /** Test-forced outcomes keyed by authority (see the __force* hooks). */
  private readonly forcedTransient = new Set<string>();
  private readonly forcedHardFailure = new Set<string>();

  constructor(config: ConfigService) {
    this.baseUrl = config.get<string>(
      'uploads.publicBaseUrl',
      'http://localhost:3000',
    );
  }

  async capture(input: GatewayCaptureInput): Promise<GatewayCaptureResult> {
    const reference = `MOCK-${randomUUID()}`;
    this.issued.set(reference, input.amountRial);
    const redirectUrl =
      `${this.baseUrl}/api/v1/payments/callback/mock` +
      `?Authority=${encodeURIComponent(reference)}&Status=OK`;
    return Promise.resolve({ reference, redirectUrl });
  }

  async verify(input: {
    reference: string;
    amountRial: number;
  }): Promise<GatewayVerifyResult> {
    // Forced outcomes let tests exercise the retry (transient) and hard-fail
    // branches of the payment-verification flow deterministically.
    if (this.forcedTransient.has(input.reference)) {
      return Promise.resolve({
        status: 'failed',
        transient: true,
        reason: 'forced transient failure',
      });
    }
    if (this.forcedHardFailure.has(input.reference)) {
      return Promise.resolve({
        status: 'failed',
        transient: false,
        reason: 'forced hard failure',
      });
    }
    if (this.issued.has(input.reference)) {
      return Promise.resolve({
        status: 'verified',
        receiptRef: `MOCKREF-${input.reference}`,
        paidAmountRial: this.issued.get(input.reference) ?? input.amountRial,
        gatewayWageRial: 0,
      });
    }
    // Never-issued reference (e.g. a forged callback) → non-transient failure.
    return Promise.resolve({
      status: 'failed',
      transient: false,
      reason: 'unknown reference',
    });
  }

  async inquire(input: { reference: string }): Promise<GatewayInquiryResult> {
    if (this.issued.has(input.reference)) {
      return Promise.resolve({
        status: 'paid',
        receiptRef: `MOCKREF-${input.reference}`,
        paidAmountRial: this.issued.get(input.reference) ?? 0,
      });
    }
    return Promise.resolve({ status: 'not_paid', reason: 'unknown reference' });
  }

  /** Test hook: make verify() return a transient (retryable) failure for this reference. */
  __forceTransientFailure(reference: string): void {
    this.forcedTransient.add(reference);
  }

  /** Test hook: make verify() return a hard (non-retryable) failure for this reference. */
  __forceHardFailure(reference: string): void {
    this.forcedHardFailure.add(reference);
  }

  /** Test hook: clear all issued/forced state between test cases. */
  __reset(): void {
    this.issued.clear();
    this.forcedTransient.clear();
    this.forcedHardFailure.clear();
  }
}
