/**
 * Returning money to the card it came from.
 *
 * Deliberately the narrowest of the three ports, and deliberately not the
 * ordinary refund path: a client cancelling a booking gets wallet credit, an
 * internal ledger movement that touches no gateway. This exists only for the
 * admin escape hatch — a dispute or goodwill case where the money genuinely
 * has to leave the platform and go back to the payer's card.
 */

export interface RefundRequestInput {
  /** The original capture's gateway transaction id. */
  readonly gatewayTransactionId: string;
  /** Integer Rial. Omit for a full refund of the original amount. */
  readonly amountRial?: number;
  readonly description?: string;
  readonly notifyUrl?: string;
}

export type RefundState = 'pending' | 'done' | 'failed';

export interface RefundSnapshot {
  readonly gatewayRefundId: string;
  readonly state: RefundState;
  readonly amountRial: number;
  readonly wageRial: number;
  readonly receiptUrl: string | null;
}

export type RefundSubmitResult =
  | { readonly status: 'accepted'; readonly snapshot: RefundSnapshot }
  | {
      readonly status: 'rejected';
      readonly transient: boolean;
      readonly code: string;
      readonly reason: string;
    };

export interface RefundPort {
  submit(input: RefundRequestInput): Promise<RefundSubmitResult>;
  inquire(gatewayRefundId: string): Promise<RefundSnapshot | null>;
}

export const REFUND_GATEWAY = Symbol('REFUND_GATEWAY');
