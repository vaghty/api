import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  GatewayCaptureInput,
  GatewayCaptureResult,
  GatewayInquiryResult,
  GatewayVerifyResult,
  PaymentGatewayPort,
} from '../../../common/interfaces/payment-gateway.port';
import { PaymentGateway } from '../../../common/enums';

/**
 * Development/test PaymentProvider that simulates a gateway entirely
 * in-process, so the full hold → confirm → callback → verify checkout loop is
 * drivable without a live gateway account. capture hands back a redirectUrl
 * pointing straight at the frontend's own callback page carrying
 * `token`/`payment_status=OK`, so following it exercises exactly the path a
 * real Vandar return takes — the page, then the server-to-server verify.
 * verify succeeds only for references this instance issued; an unknown token
 * is a failure, not a silent success.
 *
 * This is NOT throwaway scaffolding. Vandar rejects any callback_url outside
 * a registered domain, so the live gateway is unreachable from a developer
 * machine (docs/vandar.md §3.1) — the mock is the only way most of the team
 * can run the booking flow at all, and it stays a first-class adapter.
 */
@Injectable()
export class MockPaymentProvider implements PaymentGatewayPort {
  /**
   * The gateway this stand-in impersonates.
   *
   * Vandar, because Vandar is the gateway this product uses — Zarinpal is a
   * v1 leftover that never had an account. Not a `mock` enum member either: a
   * development payment row should be shaped exactly like a production one, so
   * that a reconciliation, an admin screen or a report written against dev
   * data is written against the truth.
   */
  readonly gateway = PaymentGateway.VANDAR;

  /** References this instance minted, with the amount each was opened for. */
  private readonly issued = new Map<string, number>();
  /** Test-forced outcomes keyed by authority (see the __force* hooks). */
  private readonly forcedTransient = new Set<string>();
  private readonly forcedHardFailure = new Set<string>();

  /**
   * Returns the caller straight to `input.callbackUrl` — the same page a real
   * Vandar checkout returns to — with Vandar's own query shape
   * (`token` + `payment_status`, docs/vandar.md §4.2).
   *
   * It used to redirect to the API's `/payments/callback/mock` with Zarinpal's
   * `Authority`/`Status`. That meant the one path everyone could actually run
   * locally was the one path production would never take, so the Vandar wire
   * format was never exercised until it was exercised by a real payer.
   */
  async capture(input: GatewayCaptureInput): Promise<GatewayCaptureResult> {
    const reference = `MOCK-${randomUUID()}`;
    this.issued.set(reference, input.amountRial);
    const separator = input.callbackUrl.includes('?') ? '&' : '?';
    const redirectUrl =
      `${input.callbackUrl}${separator}` +
      `token=${encodeURIComponent(reference)}&payment_status=OK`;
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
