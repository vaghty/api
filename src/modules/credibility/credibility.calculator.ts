import { BASIS_POINTS_DENOMINATOR } from '../../common/utils/basis-points.util';
import { CredibilityTier } from '../../common/enums';

/**
 * Behavioural credibility, as pure rules (docs/سند-مدل-درآمدی-Vaghty.md §4.5).
 *
 * The escalation is deliberately blunt and explainable: one no-show is a
 * warning, two inside the window means paying in full everywhere, three means
 * a human looks at the account. A client can be told exactly why their
 * deposit went up, which a score they cannot see could never do.
 *
 * Note the penalty is not confined to the provider who was stood up. A
 * no-show costs whichever salon it happened to, but the behaviour it predicts
 * is about the client — so the higher floor follows them.
 */

export interface CredibilityInput {
  /** No-shows inside the rolling window. */
  readonly noShowCount: number;
  readonly lateCancelCount: number;
  readonly completedCount: number;
  /** `no_show_strikes_to_max_floor`, admin-configurable. */
  readonly strikesToMaxFloor: number;
}

export interface CredibilityOutcome {
  readonly tier: CredibilityTier;
  /** 0 means "no personal minimum"; service and platform floors still apply. */
  readonly effectiveMinDepositBp: number;
}

/** A third strike is one past the floor-raising threshold. */
const SUSPENSION_MARGIN = 1;

export function assessCredibility(input: CredibilityInput): CredibilityOutcome {
  const threshold = Math.max(input.strikesToMaxFloor, 1);

  if (input.noShowCount >= threshold + SUSPENSION_MARGIN) {
    // Past arguing with. The account stops booking until a human decides.
    return {
      tier: CredibilityTier.SUSPENDED,
      effectiveMinDepositBp: BASIS_POINTS_DENOMINATOR,
    };
  }

  if (input.noShowCount >= threshold) {
    // Full prepayment everywhere. Not a punishment so much as the only terms
    // on which a salon can afford to hold time for them.
    return {
      tier: CredibilityTier.RESTRICTED,
      effectiveMinDepositBp: BASIS_POINTS_DENOMINATOR,
    };
  }

  if (input.noShowCount > 0) {
    // A warning with no financial effect. The point is that the next one has
    // a consequence they were told about in advance.
    return { tier: CredibilityTier.WATCH, effectiveMinDepositBp: 0 };
  }

  // Completions earn nothing but a label today. The doc's zero-cash-cost
  // incentive is that a clean history keeps the floor at whatever the salon
  // set, while a spoiled one raises it — the reward is the absence of a
  // penalty, which costs the platform nothing to give.
  if (input.completedCount > 0) {
    return { tier: CredibilityTier.GOOD, effectiveMinDepositBp: 0 };
  }

  return { tier: CredibilityTier.NEW, effectiveMinDepositBp: 0 };
}

/** Whether a client in this tier may book at all. */
export function canBook(tier: CredibilityTier): boolean {
  return tier !== CredibilityTier.SUSPENDED;
}
