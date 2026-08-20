import { JournalEntry, JournalLeg } from '../ledger/journal-entry';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
} from '../../common/enums';
import { CancellationOutcome } from './cancellation.calculator';

/**
 * Turns a reservation outcome into the exact money movement it implies —
 * expressed as a balanced journal entry, not as three loose numbers.
 *
 * That shape is the point. The previous generation of this file returned
 * `{ clientWalletCreditRial, providerPayableRial, platformFeeRial }` and left
 * every caller to decide what to do with them, which is precisely why the
 * money never actually moved: the numbers were computed and then dropped. An
 * entry, by contrast, is directly postable and self-checking — if the rules
 * do not add up, LedgerService rejects it and the database rejects it again
 * at COMMIT.
 *
 * Every path is pure and deterministic: no clock, no I/O, no database. The
 * timing decision has already been made by the cancellation calculator.
 *
 * ── Where the guarantee fee lives ─────────────────────────────────────────
 * The fee is recognised as revenue at capture, not here. So an outcome that
 * refunds it must DEBIT revenue to reverse the recognition, which is why the
 * fee appears in the provider-fault and free-cancellation paths but nowhere
 * else. Cash does not move in any of these entries — the money is already in
 * the Vandar wallet and merely changes owner.
 */

export type SettlementOutcome =
  | 'completed'
  | 'no_show_client'
  | 'client_cancel'
  | 'provider_cancel'
  | 'no_show_provider'
  | 'dispute_overturned';

export interface SettlementInput {
  readonly reservationId: string;
  readonly clientId: string;
  readonly providerId: string;
  readonly outcome: SettlementOutcome;
  /** Everything the client paid into escrow for this booking. */
  readonly escrowedRial: number;
  /** The fee taken at booking; already recognised as revenue. */
  readonly guaranteeFeeRial: number;
  /** Pre-decided by the commission calculator; 0 when it does not apply. */
  readonly commissionRial: number;
  /** Goodwill credit on provider fault, charged to the PROVIDER (§4.1). */
  readonly compensationRial: number;
  /** Required for `client_cancel`; ignored otherwise. */
  readonly cancellation?: CancellationOutcome;
  readonly occurredAt?: Date;
}

export interface SettlementPlan {
  readonly clientRefundRial: number;
  readonly providerPayableRial: number;
  readonly platformCommissionRial: number;
  readonly guaranteeFeeRefundRial: number;
  readonly compensationRial: number;
  /**
   * Null when the outcome moves nothing at all — a zero-price booking that
   * completed, for instance. Callers skip posting rather than being handed a
   * degenerate one-legged entry.
   */
  readonly entry: JournalEntry | null;
}

/**
 * Collects the legs of one plan, dropping any that came out at zero — a
 * commission of nothing, a fee that was never charged. A zero leg is not
 * merely untidy: findJournalEntryProblem rejects it, because a posting that
 * moves nothing is always a bug rather than a rounding artefact.
 *
 * Deliberately does NOT net two legs against the same account. Where a rule
 * credits one account twice — the client wallet in a free cancellation gets
 * both the escrow refund and the guarantee-fee refund — the plan sums them
 * explicitly before adding. Silent netting here would paper over the
 * duplicate-account mistake that the journal validator exists to surface.
 */
class LegAccumulator {
  private readonly legs: JournalLeg[] = [];

  add(leg: JournalLeg): void {
    if (leg.amountRial !== 0) {
      this.legs.push(leg);
    }
  }

  build(): JournalLeg[] {
    return this.legs;
  }
}

export function planSettlement(input: SettlementInput): SettlementPlan {
  switch (input.outcome) {
    case 'completed':
    case 'no_show_client':
      // The provider earned it. A client no-show pays exactly the same as a
      // completed visit — that is the guarantee the product sells.
      return earnedPlan(input);
    case 'client_cancel':
      return cancellationPlan(input);
    case 'provider_cancel':
    case 'no_show_provider':
    case 'dispute_overturned':
      return providerFaultPlan(input);
    default: {
      const exhaustive: never = input.outcome;
      throw new Error(`Unhandled settlement outcome: ${String(exhaustive)}`);
    }
  }
}

function earnedPlan(input: SettlementInput): SettlementPlan {
  // Commission is derived as the remainder's complement rather than rounded
  // separately, so provider share + commission is exactly the escrowed amount
  // with no Rial invented or lost.
  const commission = Math.min(input.commissionRial, input.escrowedRial);
  const providerPayableRial = input.escrowedRial - commission;

  const legs = new LegAccumulator();
  legs.add(escrowLeg(input.reservationId, input.escrowedRial));
  legs.add(providerWalletLeg(input.providerId, -providerPayableRial));
  legs.add(platformLeg(LedgerAccountKind.REVENUE_COMMISSION, -commission));

  return {
    clientRefundRial: 0,
    providerPayableRial,
    platformCommissionRial: commission,
    guaranteeFeeRefundRial: 0,
    compensationRial: 0,
    entry: buildEntry(input, LedgerTransactionKind.ESCROW_RELEASE, legs),
  };
}

function cancellationPlan(input: SettlementInput): SettlementPlan {
  const cancellation = input.cancellation;
  if (!cancellation) {
    throw new Error(
      'planSettlement: client_cancel requires a cancellation outcome',
    );
  }

  const clientRefundRial =
    cancellation.clientRefundRial + cancellation.guaranteeFeeRefundRial;

  const legs = new LegAccumulator();
  legs.add(escrowLeg(input.reservationId, input.escrowedRial));
  legs.add(
    providerWalletLeg(input.providerId, -cancellation.providerPenaltyRial),
  );
  // Debiting revenue reverses the fee recognised at capture.
  legs.add(
    platformLeg(
      LedgerAccountKind.REVENUE_GUARANTEE_FEE,
      cancellation.guaranteeFeeRefundRial,
    ),
  );
  legs.add(clientWalletLeg(input.clientId, -clientRefundRial));

  return {
    clientRefundRial,
    providerPayableRial: cancellation.providerPenaltyRial,
    platformCommissionRial: 0,
    guaranteeFeeRefundRial: cancellation.guaranteeFeeRefundRial,
    compensationRial: 0,
    entry: buildEntry(
      input,
      LedgerTransactionKind.CANCELLATION_SETTLEMENT,
      legs,
    ),
  };
}

function providerFaultPlan(input: SettlementInput): SettlementPlan {
  // The client is made whole — deposit, remainder and the guarantee fee — and
  // then compensated on top. The compensation comes out of the provider's
  // wallet, never Vaghty's: if a salon could cancel for free the whole
  // «ضمانت نوبت» promise would be a lie, and the brand would burn in the
  // first month (§4.1).
  const clientRefundRial =
    input.escrowedRial + input.guaranteeFeeRial + input.compensationRial;

  const legs = new LegAccumulator();
  legs.add(escrowLeg(input.reservationId, input.escrowedRial));
  legs.add(
    platformLeg(
      LedgerAccountKind.REVENUE_GUARANTEE_FEE,
      input.guaranteeFeeRial,
    ),
  );
  legs.add(providerWalletLeg(input.providerId, input.compensationRial));
  legs.add(clientWalletLeg(input.clientId, -clientRefundRial));

  return {
    clientRefundRial,
    providerPayableRial: 0,
    platformCommissionRial: 0,
    guaranteeFeeRefundRial: input.guaranteeFeeRial,
    compensationRial: input.compensationRial,
    entry: buildEntry(input, LedgerTransactionKind.PROVIDER_FAULT_REFUND, legs),
  };
}

function escrowLeg(reservationId: string, amountRial: number): JournalLeg {
  return {
    kind: LedgerAccountKind.ESCROW,
    ownerType: LedgerOwnerType.RESERVATION,
    ownerId: reservationId,
    amountRial,
  };
}

function clientWalletLeg(clientId: string, amountRial: number): JournalLeg {
  return {
    kind: LedgerAccountKind.CLIENT_WALLET,
    ownerType: LedgerOwnerType.CLIENT,
    ownerId: clientId,
    amountRial,
  };
}

function providerWalletLeg(providerId: string, amountRial: number): JournalLeg {
  return {
    kind: LedgerAccountKind.PROVIDER_WALLET,
    ownerType: LedgerOwnerType.PROVIDER,
    ownerId: providerId,
    amountRial,
  };
}

function platformLeg(kind: LedgerAccountKind, amountRial: number): JournalLeg {
  return {
    kind,
    ownerType: LedgerOwnerType.PLATFORM,
    ownerId: null,
    amountRial,
  };
}

function buildEntry(
  input: SettlementInput,
  kind: LedgerTransactionKind,
  legs: LegAccumulator,
): JournalEntry | null {
  const built = legs.build();
  if (built.length === 0) {
    return null;
  }
  return {
    kind,
    // One settlement per reservation, ever. Re-running any outcome path is a
    // no-op at the ledger rather than a second movement.
    idempotencyKey: `settle:${input.reservationId}`,
    reservationId: input.reservationId,
    legs: built,
    description: `settlement: ${input.outcome}`,
    occurredAt: input.occurredAt,
  };
}
