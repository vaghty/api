import { applyBasisPoints, clamp } from '../../common/utils/basis-points.util';

/**
 * The four-tier cancellation policy (docs/سند-مدل-درآمدی-Vaghty.md §3.4).
 *
 * ── The golden rule ───────────────────────────────────────────────────────
 * The penalty is always a share of the service's DEPOSIT FLOOR, never of what
 * the client actually paid. Every Rial above the floor comes back in full, in
 * every circumstance.
 *
 * That single choice fixes both defects §3.2–3.3 identify in the old policy:
 *
 *   - Cancelling early used to cost 30%, exactly as much as not showing up at
 *     all. A client who realised on Monday they could not make Friday had no
 *     reason to say so, so the slot was never resold and the cancellation
 *     became a no-show. The platform's whole purpose is to prevent that.
 *   - Paying more used to mean risking more (a 100% prepayer forfeited 50%
 *     against a 30% payer's 30%), which punished exactly the trust the
 *     product wants to encourage.
 *
 * It is also self-tuning: a salon that wants stronger protection raises its
 * own deposit floor, and the under-24h penalty rises with it. A 70% bridal
 * floor yields a 70% late-cancellation penalty without a separate rule.
 *
 * ── Boundaries ────────────────────────────────────────────────────────────
 * Stated as "more than 48 hours" and "24 to 48 hours", so the comparisons are
 * strict above and inclusive below: exactly 48h out is the middle tier, and
 * exactly 24h out is still the middle tier.
 */

export type CancellationTier = 'free' | 'partial' | 'full' | 'no_show';

export interface CancellationInput {
  /** Penalty base: a share of the SERVICE PRICE, snapshotted at booking. */
  readonly depositFloorRial: number;
  /** Everything the client has actually paid into escrow (deposit + remainder). */
  readonly escrowedRial: number;
  readonly guaranteeFeeRial: number;
  readonly startTime: Date;
  /** Injected, never Date.now(), so the tier boundaries are testable. */
  readonly now: Date;
  readonly farHours: number;
  readonly nearHours: number;
  readonly midPenaltyBp: number;
  /** True for a no-show, which skips the clock entirely. */
  readonly isNoShow: boolean;
}

export interface CancellationOutcome {
  readonly tier: CancellationTier;
  /** Forfeited to the provider. */
  readonly providerPenaltyRial: number;
  /** Returned to the client's wallet out of escrow. */
  readonly clientRefundRial: number;
  readonly guaranteeFeeRefundRial: number;
}

const MS_PER_HOUR = 3_600_000;

export function decideCancellation(
  input: CancellationInput,
): CancellationOutcome {
  const tier = decideTier(input);
  const rawPenalty = penaltyForTier(tier, input);

  // Clamp to what is actually held. Unreachable while the platform floor
  // stays at or below the deposit the client paid, but a settlement must
  // never promise a provider money that was never collected.
  const providerPenaltyRial = clamp(rawPenalty, 0, input.escrowedRial);

  return {
    tier,
    providerPenaltyRial,
    clientRefundRial: input.escrowedRial - providerPenaltyRial,
    // The fee is a guarantee, and the client consumed it by breaking the
    // appointment — except when they gave enough notice for the slot to be
    // resold, in which case nothing was consumed (§3.5).
    guaranteeFeeRefundRial: tier === 'free' ? input.guaranteeFeeRial : 0,
  };
}

function decideTier(input: CancellationInput): CancellationTier {
  if (input.isNoShow) {
    return 'no_show';
  }
  const hoursUntilStart =
    (input.startTime.getTime() - input.now.getTime()) / MS_PER_HOUR;

  if (hoursUntilStart > input.farHours) {
    return 'free';
  }
  if (hoursUntilStart >= input.nearHours) {
    return 'partial';
  }
  return 'full';
}

function penaltyForTier(
  tier: CancellationTier,
  input: CancellationInput,
): number {
  switch (tier) {
    case 'free':
      return 0;
    case 'partial':
      return applyBasisPoints(input.depositFloorRial, input.midPenaltyBp);
    case 'full':
    case 'no_show':
      return input.depositFloorRial;
  }
  // No default branch on purpose. The switch is exhaustive over the tier
  // union, and `noImplicitReturns` turns a newly added tier into a compile
  // error here — the same protection a `never` guard would give, without an
  // unreachable line that can never be covered by a test.
}
