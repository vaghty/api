import { PaymentGateway } from '../enums';

/**
 * Taking money in. One of three narrow ports that replaced the old
 * catch-all `PaymentProvider` (docs/api-gap.md §3.2).
 *
 * The split matters because the three capabilities are provisioned
 * independently by the gateway and implemented by different subsets of
 * providers: Zarinpal can capture but has no settlement or refund API at all,
 * and Vandar enables each product per account. One fat interface forced every
 * adapter to implement methods it could never honour, which is how you end up
 * with `throw new Error('not supported')` scattered through a money layer.
 *
 * Results are discriminated unions rather than `{ ok, transient? }` bags, so
 * the compiler forces every caller to handle the failure branch and cannot
 * read `receiptRef` off a failure by accident.
 */

export interface GatewayCaptureInput {
  /** Integer Rial. Converted at the adapter edge, never before. */
  readonly amountRial: number;
  readonly reservationId: string;
  /** Must be on a domain registered with the gateway (docs/vandar.md §3.1). */
  readonly callbackUrl: string;
  readonly description: string;
  /** Our own invoice reference; surfaced in the gateway's dashboard. */
  readonly factorNumber?: string;
  /** Lets the payer see their saved cards. Optional, never required. */
  readonly mobileNumber?: string;
}

export interface GatewayCaptureResult {
  /** The gateway's handle for this attempt (Vandar token, Zarinpal authority). */
  readonly reference: string;
  readonly redirectUrl: string;
}

export type GatewayVerifyResult =
  | {
      readonly status: 'verified';
      /** The receipt the customer can be shown, and our proof of capture. */
      readonly receiptRef: string;
      /** What actually landed, per the gateway. May differ from what we asked. */
      readonly paidAmountRial: number;
      /** The gateway's own cut, recorded as a ledger expense. */
      readonly gatewayWageRial: number;
      readonly cardMask?: string;
    }
  | {
      readonly status: 'failed';
      /**
       * True only when retrying could plausibly succeed: network error,
       * timeout, 5xx, rate limit. An IP that is not allowlisted, an amount
       * below the gateway minimum, or an unregistered callback domain are all
       * permanent — retrying those just delays the real diagnosis.
       */
      readonly transient: boolean;
      readonly reason: string;
    };

/**
 * Independent read of a payment's state, used when `verify` cannot answer.
 *
 * This is not redundant with verify: Vandar's verify responds exactly once
 * per transaction, so a crash between their commit and ours leaves verify
 * returning failure for a payment that genuinely succeeded. Inquiry is the
 * only way back to the truth (docs/vandar.md §4.5).
 */
export type GatewayInquiryResult =
  | {
      readonly status: 'paid';
      readonly receiptRef: string;
      readonly paidAmountRial: number;
    }
  | { readonly status: 'awaiting_confirmation' }
  | { readonly status: 'not_paid'; readonly reason: string }
  | {
      readonly status: 'unknown';
      readonly transient: boolean;
      readonly reason: string;
    };

export interface PaymentGatewayPort {
  /**
   * Which processor this adapter actually talks to, recorded on every payment
   * row it creates.
   *
   * Exists because the column used to be hardcoded to `zarinpal` for every
   * payment regardless of the bound gateway — a v1 leftover that survived the
   * move to Vandar. Nothing dispatches on the column, so no money moved
   * wrongly, but every payment record and every admin screen named the wrong
   * processor, and a reconciliation that trusted it would have been comparing
   * Vandar's statements against rows labelled Zarinpal.
   *
   * The mock reports the gateway it stands in for rather than inventing a
   * `mock` member: a dev payment row should be shaped exactly like a real one,
   * and the enum is a record of processors we have accounts with.
   */
  readonly gateway: PaymentGateway;

  capture(input: GatewayCaptureInput): Promise<GatewayCaptureResult>;
  verify(input: {
    reference: string;
    amountRial: number;
  }): Promise<GatewayVerifyResult>;
  inquire(input: { reference: string }): Promise<GatewayInquiryResult>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
