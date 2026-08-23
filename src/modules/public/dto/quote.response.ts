import { ApiProperty } from '@nestjs/swagger';

/**
 * Why the effective deposit floor is what it is — so a UI can explain the
 * number instead of just displaying it.
 *
 * 'service'     — the provider's own per-service floor is the binding one.
 * 'platform'    — the platform minimum (`min_deposit_floor_bp`) is binding.
 * 'credibility' — the CALLER's own no-show history raised their personal
 *                 floor above both. Only ever returned to an authenticated
 *                 client, and only ever about themselves.
 *
 * Re-exported from the calculator rather than declared here: the value is
 * decided by the same `max` that produces the floor, and a second definition
 * is a second thing to keep in step.
 */
export type { DepositFloorReason } from '../../pricing/deposit.calculator';
import type { DepositFloorReason } from '../../pricing/deposit.calculator';

/**
 * GET /public/providers/:username/quote — the server-computed price breakdown
 * for a basket, before any hold exists.
 *
 * WHY THIS ENDPOINT EXISTS
 * ------------------------
 * Without it, the booking UI has to re-implement `computeBlendedDepositFloor`,
 * `computeGuaranteeFee` and `computeRemainder` in TypeScript and keep them in
 * step with the backend forever. Money maths gets exactly one implementation,
 * and this is it — the same three calculators the hold path calls, in the same
 * order, reading the same `platform_settings` snapshot.
 *
 * WHAT IT DELIBERATELY DOES NOT DO — and this diverges from the plan
 * ------------------------------------------------------------------
 * The MVP plan specified an optional `clientPhone` parameter so the quote
 * could apply that client's credibility-derived floor. **That parameter is not
 * implemented, on purpose.**
 *
 * This endpoint is unauthenticated. Accepting a phone number and returning a
 * floor that varies with that person's no-show history turns it into an oracle:
 * anyone who knows a phone number could probe it and learn whether its owner
 * has strikes against them. That is a disclosure of one person's conduct to
 * another, over an endpoint with no auth at all, and no booking flow needs it —
 * the client booking is the client, and they are about to authenticate anyway.
 *
 * WHAT IT DOES DO INSTEAD — the authenticated variant, shipped Day 6
 * ------------------------------------------------------------------
 * The paragraph above closed by saying that if a credibility-aware quote were
 * ever wanted, the correct shape is one that reads the floor for the CALLER's
 * own account rather than a supplied phone number. That is now what happens:
 * the route carries `OptionalJwtAuthGuard`, and a request arriving with a
 * client's bearer token is priced with that client's own credibility floor.
 * Anonymous requests are unchanged, byte for byte. No token can ask about
 * anyone but its holder, so the oracle above is still closed.
 *
 * It was not optional in the end. The claim that the consequence was "bounded
 * and self-correcting" — quote here, re-render from the hold — was wrong,
 * because the hold does not re-render: `assertDepositWithinBand` REJECTS a
 * deposit below the credibility floor. A `restricted` client (floor 10000bp)
 * offered a 30% minimum by this endpoint, choosing it, got 422
 * DEPOSIT_BELOW_FLOOR with a message naming the service, and every preset the
 * chooser could offer was derived from the same too-low band. They could not
 * book at all, and nothing on the screen said why. Verified against the
 * running API on 2026-08-23 before this was changed.
 */
export class QuoteResponse {
  @ApiProperty({
    example: 5_000_000,
    description: 'Sum of the requested services, in Rial.',
  })
  totalPriceRial: number;

  @ApiProperty({
    example: 30,
    description: 'Sum of the requested service durations, in minutes.',
  })
  totalDurationMin: number;

  @ApiProperty({
    example: 3000,
    description:
      'The effective floor as a rate, in basis points. Blended across the ' +
      'basket when services carry different floors.',
  })
  depositFloorBp: number;

  @ApiProperty({
    example: 1_500_000,
    description:
      'The least the client may deposit, in Rial. Omitting depositRial on the ' +
      'hold pays exactly this.',
  })
  minDepositRial: number;

  @ApiProperty({
    example: 5_000_000,
    description:
      'The most the client may deposit — the full service price. Nobody may ' +
      'prepay more than the service costs.',
  })
  maxDepositRial: number;

  @ApiProperty({
    example: 1_500_000,
    description:
      'The deposit this quote is priced at: the requested amount clamped into ' +
      '[minDepositRial, maxDepositRial], or the floor when none was requested.',
  })
  depositRial: number;

  @ApiProperty({
    example: false,
    description:
      'True when the requested depositRial fell outside the band and was ' +
      'clamped. Lets a slider show why it snapped instead of silently moving.',
  })
  depositClamped: boolean;

  @ApiProperty({
    example: 150_000,
    description:
      '«ضمانت نوبت» in Rial — a share of the SERVICE price, not of the ' +
      'deposit, so two clients booking the same haircut owe the same ' +
      'guarantee whether one pays 30% and the other 100%. Zero on a free ' +
      'booking. Always its own labelled line.',
  })
  guaranteeFeeRial: number;

  @ApiProperty({
    example: 1_650_000,
    description:
      'depositRial + guaranteeFeeRial — what the gateway will actually charge.',
  })
  payableNowRial: number;

  @ApiProperty({
    example: 3_500_000,
    description: 'Owed at the salon: totalPriceRial − depositRial.',
  })
  remainderRial: number;

  @ApiProperty({
    enum: ['service', 'platform', 'credibility'],
    example: 'platform',
    description:
      'Which rule set the floor, so a UI can say "this salon asks for 50%" ' +
      'rather than only showing a number. `credibility` means the caller\'s ' +
      'own history raised it, and is returned only on an authenticated quote ' +
      'and only about the caller. Ties resolve downward — a credibility ' +
      'floor that merely matches what the salon already asked for is not ' +
      'reported as credibility, because it changed nothing.',
  })
  floorReason: DepositFloorReason;

  @ApiProperty({
    example: 0,
    description:
      "The caller's own credibility-derived deposit floor, in basis points. " +
      'Zero for an anonymous quote and for any client with no strikes — which ' +
      'is nearly all of them. Present so a UI can name the amount rather than ' +
      'only the reason, and so it can tell "your floor is 100%" apart from ' +
      '"your floor is 0% and the salon asks 100%", which `floorReason` alone ' +
      'collapses.',
  })
  credibilityFloorBp: number;

  @ApiProperty({
    example: false,
    description:
      'True when the basket totals zero. Free bookings take no deposit and no ' +
      'guarantee fee, and confirm without a gateway round-trip.',
  })
  isFree: boolean;
}
