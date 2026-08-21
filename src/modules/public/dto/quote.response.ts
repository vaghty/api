import { ApiProperty } from '@nestjs/swagger';

/**
 * Why the effective deposit floor is what it is — so a UI can explain the
 * number instead of just displaying it.
 *
 * 'service'  — the provider's own per-service floor is the binding one.
 * 'platform' — the platform minimum (`min_deposit_floor_bp`) is binding.
 *
 * There is deliberately no 'credibility' value here; see the note on
 * `QuoteResponse` about why this endpoint never applies a credibility floor.
 */
export type DepositFloorReason = 'service' | 'platform';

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
 * The practical consequence is bounded and self-correcting. For a client with
 * no strikes — which is nearly all of them — this quote is exact. For a client
 * whose credibility raises their floor, the authoritative number arrives in the
 * `money` block of the hold response (`POST /reservations`), which is computed
 * with credibility applied and is what they are actually charged. A UI should
 * therefore quote from here and re-render from the hold response, never assume
 * the quote is final.
 *
 * If a credibility-aware quote is wanted later, the correct shape is an
 * authenticated variant that reads the floor for the CALLER's own account, not
 * a phone lookup.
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
    enum: ['service', 'platform'],
    example: 'platform',
    description:
      'Which rule set the floor, so a UI can say "this salon asks for 50%" ' +
      'rather than only showing a number.',
  })
  floorReason: DepositFloorReason;

  @ApiProperty({
    example: false,
    description:
      'True when the basket totals zero. Free bookings take no deposit and no ' +
      'guarantee fee, and confirm without a gateway round-trip.',
  })
  isFree: boolean;
}
