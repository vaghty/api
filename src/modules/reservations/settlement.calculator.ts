/**
 * Pure settlement math (docs/final-product.md §8.3's table, docs/roadmap-v1-core.md
 * §1.5) — no I/O, no DB, no gateway calls. SettlementService is the only
 * caller; every code path that decides "who gets what" for a reservation
 * goes through this one function, so the money rules can never drift
 * between the cancel/outcome/dispute-resolution call sites. Joins
 * currency.util.ts and interval.util.ts on the 100%-branch coverage tier
 * (backend/CLAUDE.md) — this is exactly the class of function that tier
 * exists for.
 */

export type SettlementOutcome =
  | 'client_cancel'
  | 'provider_cancel'
  | 'completed'
  | 'no_show_client'
  | 'no_show_provider'
  | 'dispute_overturned';

export interface SettlementInput {
  /** The service price only — Reservation.totalPriceRial, never including the fee. */
  servicePriceRial: number;
  /** Reservation.bookingFeeRial, snapshotted at hold-creation time. */
  bookingFeeRial: number;
  outcome: SettlementOutcome;
  /** The reservation's start time — only consulted for 'client_cancel'. */
  startTime: Date;
  /** Injected rather than read from Date.now() so this stays a pure, deterministic function for testing. */
  now: Date;
  /** config `cancel.windowMinutes` — the free-cancellation boundary. */
  cancelWindowMinutes: number;
}

export interface SettlementResult {
  /** Credited to the client's digital wallet immediately (WalletService). Never negative. */
  clientWalletCreditRial: number;
  /** Released to the provider's IBAN by the next payout aggregation run (PayoutsService). Never negative. */
  providerPayableRial: number;
  /** Captured as Vaghty's revenue by the same release. Never negative. */
  platformFeeRial: number;
}

function fullRefund(servicePriceRial: number, bookingFeeRial: number): SettlementResult {
  return {
    clientWalletCreditRial: servicePriceRial + bookingFeeRial,
    providerPayableRial: 0,
    platformFeeRial: 0,
  };
}

function fullEarn(servicePriceRial: number, bookingFeeRial: number): SettlementResult {
  return {
    clientWalletCreditRial: 0,
    providerPayableRial: servicePriceRial,
    platformFeeRial: bookingFeeRial,
  };
}

/**
 * The one non-trivial branch: a client cancellation's outcome depends on
 * which side of the 4-hour boundary `now` falls on relative to `startTime`
 * (docs/final-product.md §17). `now >= cutoff` (inside the window, i.e. "too
 * late") splits the SERVICE price 10/90 and treats the booking fee as fully
 * earned — the slot was burned. `clientCreditRial` is rounded to the
 * nearest Rial; `providerPayableRial` is computed as the exact remainder
 * (servicePriceRial - clientCreditRial), never as its own independent
 * rounding, so the two always sum to exactly servicePriceRial with no Rial
 * lost or invented to rounding.
 */
function clientCancelSettlement(input: SettlementInput): SettlementResult {
  const cutoffMs =
    input.startTime.getTime() - input.cancelWindowMinutes * 60_000;
  const isLateCancel = input.now.getTime() >= cutoffMs;

  if (!isLateCancel) {
    return fullRefund(input.servicePriceRial, input.bookingFeeRial);
  }

  const clientCreditRial = Math.round(input.servicePriceRial * 0.1);
  return {
    clientWalletCreditRial: clientCreditRial,
    providerPayableRial: input.servicePriceRial - clientCreditRial,
    platformFeeRial: input.bookingFeeRial,
  };
}

export function calculateSettlement(input: SettlementInput): SettlementResult {
  switch (input.outcome) {
    case 'client_cancel':
      return clientCancelSettlement(input);
    case 'provider_cancel':
    case 'no_show_provider':
    case 'dispute_overturned':
      return fullRefund(input.servicePriceRial, input.bookingFeeRial);
    case 'completed':
    case 'no_show_client':
      return fullEarn(input.servicePriceRial, input.bookingFeeRial);
    default: {
      // Exhaustiveness guard (backend/CLAUDE.md's "exhaustive switch...with
      // a never guard" convention) — a new SettlementOutcome member added
      // without a case here is a compile error, not a silent fallthrough.
      const exhaustive: never = input.outcome;
      throw new Error(`Unhandled settlement outcome: ${String(exhaustive)}`);
    }
  }
}
