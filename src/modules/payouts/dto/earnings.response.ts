import { ApiProperty } from '@nestjs/swagger';

/**
 * A provider's money position, in one object (B7).
 *
 * ── WHY THIS IS SOURCED FROM THE LEDGER AND NOT FROM RESERVATIONS ─────────
 *
 * The Generation-2 earnings screen aggregated over the `reservations` table,
 * filtering on a column nothing ever wrote. It returned zero rows, forever,
 * and it did so silently — a provider saw «۰ تومان» and concluded the platform
 * owed them nothing. There was no error to notice.
 *
 * Every figure here comes from the double-entry ledger or from the payouts
 * table, which are the two places money actually is. `availableRial` is a
 * wallet balance, which means it is the sum of its own postings by
 * construction and cannot disagree with them.
 *
 * ── THE FOUR NUMBERS, AND WHY EACH IS SEPARATE ────────────────────────────
 *
 * A provider asks four different questions about their money and they have
 * four different answers. Collapsing them into one "balance" is what makes an
 * earnings screen untrustworthy:
 *
 *   pending    the client has paid, but the appointment has not cleared its
 *              dispute window, so the money is still in escrow. Real, not
 *              theirs yet.
 *   available  settled into their wallet and payable at the next run.
 *   paidOut    already sent to their bank.
 *   lifetime   everything ever earned, for the "was this worth it" question.
 */
export class EarningsResponse {
  @ApiProperty({
    example: 4_200_000,
    description:
      'Held in escrow for appointments that have happened but whose dispute ' +
      'window has not closed. The client has paid; the money is not the ' +
      "provider's yet. Shown separately rather than folded into `available` " +
      'because a provider who sees it as spendable and then cannot withdraw ' +
      'it concludes the platform is holding their money arbitrarily.',
  })
  pendingRial: number;

  @ApiProperty({
    example: 12_500_000,
    description:
      'Settled into the provider wallet and payable at the next payout run. ' +
      'Read from the ledger account balance, so it cannot drift from the ' +
      'entries that produced it. CAN BE NEGATIVE: a refund or a compensation ' +
      'charge may land after the provider was already paid out, and a ' +
      'negative balance blocks the next payout until it clears.',
  })
  availableRial: number;

  @ApiProperty({
    example: 86_000_000,
    description: 'Sum of every payout already marked paid.',
  })
  paidOutRial: number;

  @ApiProperty({
    example: 98_500_000,
    description:
      'Everything ever earned: paid out, plus what is in the wallet now, ' +
      'plus what is still in escrow. The answer to "has this been worth it".',
  })
  lifetimeRial: number;

  @ApiProperty({
    example: 9_850_000,
    description:
      "Vaghty's total take on this provider's bookings — commission plus " +
      'guarantee fees. Disclosed rather than hidden: a provider who cannot ' +
      'see what the platform charged them will assume the worst, and the ' +
      'number is defensible.',
  })
  platformFeeRial: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'When the next payout run will sweep the wallet, ISO-8601. Null when ' +
      'there is nothing to pay out — no schedule is more honest than a date ' +
      'on which nothing will happen.',
  })
  nextPayoutAt: string | null;

  @ApiProperty({
    description:
      'Whether a payout can actually run. False when no verified payout ' +
      'account is registered, or when the wallet is negative. The reason is ' +
      'in `payoutBlockedReason`.',
  })
  payoutReady: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['no_account', 'account_unverified', 'negative_balance', null],
    description:
      'Why a payout cannot run, or null when it can. Each maps to a specific ' +
      'action the provider can take, which is the only reason to distinguish ' +
      'them — a single "payouts unavailable" tells them nothing to do.',
  })
  payoutBlockedReason:
    'no_account' | 'account_unverified' | 'negative_balance' | null;
}
