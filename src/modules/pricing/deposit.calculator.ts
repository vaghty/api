import {
  applyBasisPoints,
  BASIS_POINTS_DENOMINATOR,
} from '../../common/utils/basis-points.util';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * The three-layer deposit rule (docs/سند-مدل-درآمدی-Vaghty.md §2.1).
 *
 *   layer 1 — platform floor:  no provider may go below 30%
 *   layer 2 — provider floor:  per service, at or above the platform floor
 *   layer 3 — client choice:   anything from the effective floor up to 100%
 *
 * A fourth input joins them: a client whose no-show history has caught up
 * with them carries a personal minimum that overrides everything below it
 * (§4.5). The effective floor is simply the strictest of the four, which is
 * why this is a `max` and not a precedence chain — every layer is a MINIMUM,
 * so they compose without any ordering question.
 */

export interface DepositFloorInput {
  readonly servicePriceRial: number;
  /** The provider's own floor for this service. */
  readonly serviceDepositFloorBp: number;
  /** Platform-wide absolute minimum (`min_deposit_floor_bp`). */
  readonly platformMinDepositFloorBp: number;
  /** This client's credibility-derived minimum; 0 when they have no history. */
  readonly clientMinDepositFloorBp: number;
}

export interface DepositFloor {
  readonly effectiveFloorBp: number;
  readonly floorRial: number;
  /** Nobody may prepay more than the service costs. */
  readonly maxRial: number;
}

export function computeDepositFloor(input: DepositFloorInput): DepositFloor {
  const effectiveFloorBp = Math.max(
    input.serviceDepositFloorBp,
    input.platformMinDepositFloorBp,
    input.clientMinDepositFloorBp,
  );
  return {
    effectiveFloorBp,
    floorRial: applyBasisPoints(input.servicePriceRial, effectiveFloorBp),
    maxRial: input.servicePriceRial,
  };
}

/**
 * Validate the client's chosen deposit against the computed band.
 *
 * Throws rather than returning a result, matching ReservationStateMachine —
 * an out-of-band deposit is a rejected request, not a value the caller is
 * expected to inspect and recover from.
 *
 * A zero-price booking is the one case where floor and max are both zero and
 * a zero deposit is correct; the range check handles it without a special
 * case, since 0 is within [0, 0].
 */
export function assertDepositWithinBand(
  depositRial: number,
  floor: DepositFloor,
): void {
  if (!Number.isInteger(depositRial)) {
    throw new DomainException('DEPOSIT_BELOW_FLOOR', {
      minimum: floor.floorRial,
    });
  }
  if (depositRial < floor.floorRial) {
    throw new DomainException('DEPOSIT_BELOW_FLOOR', {
      minimum: floor.floorRial,
    });
  }
  if (depositRial > floor.maxRial) {
    throw new DomainException('DEPOSIT_ABOVE_TOTAL', {
      maximum: floor.maxRial,
    });
  }
}

/** One booked service's contribution to a blended floor. */
export interface DepositFloorLineItem {
  readonly priceRial: number;
  readonly depositFloorBp: number;
}

/**
 * The floor for a booking of several services at once.
 *
 * Blended, not the strictest of them. A trim with a 30% floor booked
 * alongside a bridal package with a 70% floor should carry 70% of the
 * package and 30% of the trim — taking the maximum would charge bridal-level
 * protection on the haircut, and taking the minimum would leave the salon
 * exposed on exactly the booking it most wanted covered.
 *
 * The platform minimum and the client's credibility floor then apply to the
 * total, since both are properties of the booking rather than of any one
 * service.
 */
export function computeBlendedDepositFloor(
  lineItems: readonly DepositFloorLineItem[],
  platformMinDepositFloorBp: number,
  clientMinDepositFloorBp: number,
): DepositFloor {
  const servicePriceRial = lineItems.reduce(
    (sum, item) => sum + item.priceRial,
    0,
  );
  const perServiceFloorRial = lineItems.reduce(
    (sum, item) => sum + applyBasisPoints(item.priceRial, item.depositFloorBp),
    0,
  );

  const booking = Math.max(platformMinDepositFloorBp, clientMinDepositFloorBp);
  const floorRial = Math.max(
    perServiceFloorRial,
    applyBasisPoints(servicePriceRial, booking),
  );

  return {
    // Reported back as the rate this floor represents, so the reservation
    // snapshot records one comparable number rather than a list.
    effectiveFloorBp:
      servicePriceRial === 0
        ? booking
        : Math.round((floorRial * BASIS_POINTS_DENOMINATOR) / servicePriceRial),
    floorRial,
    maxRial: servicePriceRial,
  };
}

/** What is still owed after the deposit — settled online or at the chair. */
export function computeRemainder(
  servicePriceRial: number,
  depositRial: number,
): number {
  return servicePriceRial - depositRial;
}
