import { ApiProperty } from '@nestjs/swagger';
import { CancellationTier } from '../../pricing/cancellation.calculator';

/**
 * GET /reservations/:id/cancellation-preview — what cancelling right now would
 * cost, priced by the server.
 *
 * WHY THIS ENDPOINT EXISTS
 * ------------------------
 * The pre-pivot API refused to cancel inside a 4-hour window with
 * `CANCEL_WINDOW_CLOSED`. That rule converted cancellations into no-shows,
 * which is precisely the problem the product exists to solve, so it was
 * removed: **a client may always cancel, and the tier decides the price.**
 *
 * That change moves work onto the UI. A blocked button becomes a *priced
 * confirmation* — "cancel now and you forfeit X, we return Y" — and the UI must
 * not compute those numbers itself. The tier boundaries are strict above and
 * inclusive below, the penalty is a share of the deposit FLOOR rather than of
 * what was actually paid, and the guarantee fee comes back only in the free
 * tier. Re-deriving that client-side is three chances to disagree with
 * settlement about real money.
 *
 * So this endpoint runs the same `decideCancellation` the settlement path runs,
 * against the same snapshot columns and the same live escrow balance, and
 * returns the answer. It moves no money and mutates nothing.
 */
export class CancellationPreviewResponse {
  @ApiProperty({
    enum: ['free', 'partial', 'full', 'no_show'],
    example: 'partial',
    description:
      'Which tier applies right now. free: more than farHours out, nothing ' +
      'owed and the guarantee fee returns. partial: between the windows, ' +
      'midPenaltyBp of the floor is forfeit. full: inside nearHours, the whole ' +
      'floor is forfeit.',
  })
  tier: CancellationTier;

  @ApiProperty({
    example: 36.5,
    description:
      'Hours until the appointment starts, for rendering "you have N hours ' +
      'left at this price". Negative once the start time has passed.',
  })
  hoursUntilStart: number;

  @ApiProperty({
    type: Number,
    example: 48,
    description:
      'Hours until the tier changes for the worse, or null when already in ' +
      'the final tier. The honest way to show urgency without inventing it.',
    nullable: true,
  })
  hoursUntilNextTier: number | null;

  @ApiProperty({
    example: 750_000,
    description: 'Forfeited to the provider, in Rial.',
  })
  penaltyRial: number;

  @ApiProperty({
    example: 750_000,
    description: "Returned to the client's wallet out of escrow, in Rial.",
  })
  refundRial: number;

  @ApiProperty({
    example: 0,
    description:
      'How much «ضمانت نوبت» comes back, in Rial. Non-zero only in the free ' +
      'tier — the fee is a guarantee, and breaking the appointment consumes it ' +
      'unless enough notice was given for the slot to be resold.',
  })
  guaranteeFeeRefundRial: number;

  @ApiProperty({
    example: 1_500_000,
    description:
      'What is actually held in escrow for this booking right now, read from ' +
      'the ledger. Includes a remainder already paid online.',
  })
  escrowedRial: number;

  @ApiProperty({
    example: true,
    description:
      'Whether cancelling is possible at all. False only for a reservation in ' +
      'a terminal state — never because the appointment is close.',
  })
  cancellable: boolean;
}
