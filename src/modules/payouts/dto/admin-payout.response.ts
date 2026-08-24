import { ApiProperty } from '@nestjs/swagger';
import { Payout } from '../entities/payout.entity';
import { PayoutStatus } from '../../../common/enums';
import { PayoutLineItemResponse } from './payout-line-item.response';

/** Everything the payout row needs that does not live on the payout itself. */
export interface PayoutProviderContext {
  readonly displayName: string;
  readonly phone: string;
  readonly walletBalanceRial: number;
  readonly blockedReason: PayoutBlockedReason;
}

/**
 * Why this provider cannot be paid, or null when they can.
 *
 * Deliberately the SAME union as `EarningsResponse.payoutBlockedReason`, which
 * the provider sees on their own earnings screen. Two vocabularies for one
 * fact is how an operator ends up telling a provider their payout is fine
 * while the provider's own screen says their account is unverified.
 */
export type PayoutBlockedReason =
  | 'no_account'
  | 'account_unverified'
  | 'negative_balance'
  | null;

/**
 * GET /admin/payouts — a payout row as the operator running the batch needs
 * to read it.
 *
 * ── WHY THIS IS SEPARATE FROM PayoutResponse ──────────────────────────────
 *
 * `PayoutResponse` is also served to providers at `/providers/me/payouts`,
 * and its class comment states the reason it can be shared: a payout "carries
 * no data either party shouldn't see". Everything added here breaks that —
 * another provider's name and phone, and an operator's view of whether
 * someone is blocked. So it is a separate, admin-only shape, exactly as
 * `AdminPaymentResponse` was split from `PaymentResponse` on Day 7 for the
 * same reason. It restates the shared fields rather than extending
 * `PayoutResponse`: a subclass cannot widen the static `fromEntity` the base
 * declares, and inheriting a DTO to add fields to one audience is how the
 * provider-facing shape grows an operator's fields by accident later.
 *
 * ── WHY THE BLOCK IS DECIDED HERE AND NOT IN THE BROWSER ──────────────────
 *
 * This screen is where a human makes real bank transfers by hand. A provider
 * whose wallet has gone negative — a refund or a compensation charge landing
 * after they were already paid — must not be paid again until it clears, and
 * a provider with no verified account cannot be paid at all: an IBAN typo
 * sends real money to a stranger and Iranian transfers are not reversible.
 *
 * The payout aggregation itself does not know any of this: `runAggregation`
 * sums reservation prices per provider and never looks at a wallet. That is
 * defensible for the batch — the payout is a *record* of what is owed — but
 * it means the only thing standing between a negative balance and a bank
 * transfer is what this screen tells the operator. A flag computed in the
 * browser from two other numbers would be a money rule implemented in the one
 * place with no tests and no audit trail.
 *
 * ── WHY IT IS NOT SIMPLY REFUSED ──────────────────────────────────────────
 *
 * `mark-paid` still accepts a blocked payout. The block is advisory because
 * the operator may have made the transfer anyway for a reason the system
 * cannot see, and a record that says «paid» when money left the bank is worth
 * more than a rule that keeps the books tidy and wrong. The UI confirms; it
 * does not lie about what happened.
 */
export class AdminPayoutResponse {
  @ApiProperty() id: string;

  @ApiProperty() providerId: string;

  @ApiProperty() periodStart: string;

  @ApiProperty() periodEnd: string;

  @ApiProperty() totalAmountRial: number;

  @ApiProperty({ enum: PayoutStatus }) status: PayoutStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  paidAt: Date | null;

  @ApiProperty({ type: [PayoutLineItemResponse] })
  lineItems: PayoutLineItemResponse[];

  @ApiProperty({
    description:
      'The business being paid. An operator holding a bank screen cannot ' +
      'act on a UUID.',
  })
  providerDisplayName: string;

  @ApiProperty({ description: 'E.164, for the call that follows a query.' })
  providerPhone: string;

  @ApiProperty({
    description:
      'Current provider wallet balance. Negative means money is owed TO the ' +
      'platform — the state that blocks a payout.',
  })
  providerWalletBalanceRial: number;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['no_account', 'account_unverified', 'negative_balance', null],
    description:
      'Why this payout must not be sent, or null when it may be. Server-' +
      'decided, and the same vocabulary the provider sees on their own ' +
      'earnings screen.',
  })
  payoutBlockedReason: PayoutBlockedReason;

  static fromEntity(
    payout: Payout,
    context: PayoutProviderContext,
  ): AdminPayoutResponse {
    return {
      id: payout.id,
      providerId: payout.providerId,
      periodStart: payout.periodStart,
      periodEnd: payout.periodEnd,
      totalAmountRial: payout.totalAmountRial,
      status: payout.status as PayoutStatus,
      paidAt: payout.paidAt,
      lineItems: (payout.lineItems ?? []).map((li) =>
        PayoutLineItemResponse.fromEntity(li),
      ),
      providerDisplayName: context.displayName,
      providerPhone: context.phone,
      providerWalletBalanceRial: context.walletBalanceRial,
      payoutBlockedReason: context.blockedReason,
    };
  }
}
