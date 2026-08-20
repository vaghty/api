/**
 * Paying money out to a provider's bank account.
 *
 * Kept separate from the capture port because it is provisioned separately by
 * the gateway and because most gateways simply do not have it — Zarinpal has
 * no settlement API, so it implements this port not at all rather than
 * throwing from a method it was forced to declare.
 */

export interface PayoutRequest {
  /** Integer Rial. Converted to Toman at the adapter edge (docs/vandar.md §2). */
  readonly amountRial: number;
  readonly iban: string;
  /**
   * Our idempotency key, echoed by the gateway. Using our own payout id means
   * a retried job can never produce a second real transfer.
   */
  readonly trackId: string;
  readonly description?: string;
  /** Bypass the settlement batch window, for a fee. */
  readonly instant?: boolean;
  /** Where the gateway reports status changes. Treated as a hint, not truth. */
  readonly notifyUrl?: string;
  readonly receiverNationalCode?: string;
}

/** Mirrors the gateway's own vocabulary rather than inventing our own. */
export type PayoutState = 'pending' | 'done' | 'canceled' | 'returned';

export interface PayoutSnapshot {
  readonly trackId: string;
  readonly gatewayId: string | null;
  readonly state: PayoutState;
  readonly amountRial: number;
  /** The gateway's fee for moving the money, recorded as a ledger expense. */
  readonly wageRial: number;
  readonly receiptUrl: string | null;
}

export type PayoutSubmitResult =
  | { readonly status: 'accepted'; readonly snapshot: PayoutSnapshot }
  | {
      readonly status: 'rejected';
      readonly transient: boolean;
      /** The gateway's machine-readable code, e.g. `not_enough_resource`. */
      readonly code: string;
      readonly reason: string;
    };

export interface BankHealth {
  readonly name: string;
  readonly code: string;
  readonly active: boolean;
}

/**
 * Result of checking that an IBAN exists and belongs to the right person.
 * Two separate gateway inquiries, both billed, so callers cache the outcome
 * rather than re-running it per payout.
 */
export type IbanVerification =
  | {
      readonly status: 'verified';
      readonly ownerName: string;
      readonly bankName: string;
    }
  | { readonly status: 'rejected'; readonly reason: string }
  | { readonly status: 'unavailable'; readonly reason: string };

/**
 * What the gateway says is in the pool, in Rial.
 *
 * `available` excludes money already committed to settlements in flight —
 * the reconciler compares against `total`, because the ledger counts money
 * as still ours until the transfer actually completes.
 */
export interface GatewayBalance {
  readonly totalRial: number;
  readonly availableRial: number;
}

export interface PayoutPort {
  /**
   * Confirm an IBAN before any money is sent to it. An IBAN typo sends real
   * money to a stranger, and Iranian transfers are not reversible on request.
   */
  verifyIban(input: {
    iban: string;
    nationalCode?: string | null;
  }): Promise<IbanVerification>;

  submit(request: PayoutRequest): Promise<PayoutSubmitResult>;
  /** Authoritative state. The webhook only tells us when to call this. */
  inquire(trackId: string): Promise<PayoutSnapshot | null>;
  cancel(trackId: string): Promise<boolean>;
  /** Checked before offering instant settlement, which not every bank supports. */
  bankHealth(): Promise<BankHealth[]>;
  /**
   * The real cash pool, for nightly reconciliation against our own ledger.
   * Null when the gateway cannot answer — a failed inquiry must read as
   * "unknown", never as "zero".
   */
  balance(): Promise<GatewayBalance | null>;
}

export const PAYOUT_GATEWAY = Symbol('PAYOUT_GATEWAY');
