import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EarningsResponse } from './dto/earnings.response';
import { PayoutAccountService } from './payout-account.service';
import { nextPayoutRunAt } from './payout-period.util';
import { LedgerService } from '../ledger/ledger.service';
import {
  DisputeResolution,
  DisputeStatus,
  LedgerAccountKind,
  PayoutStatus,
  ReservationStatus,
} from '../../common/enums';

/**
 * A provider's money position (B7).
 *
 * ── THE BUG THIS REPLACES ─────────────────────────────────────────────────
 *
 * The Generation-2 earnings query aggregated over `reservations` filtering on
 * a column nothing ever wrote. It returned zero rows on every call and did so
 * without error, so a provider saw «۰ تومان» and reasonably concluded they had
 * earned nothing. The same defect had already been found and fixed once in the
 * payout runner (`api-gap.md` §2.1); this is the read side of it.
 *
 * Everything here therefore reads from the two places money actually is:
 * the double-entry ledger, and the payouts table.
 *
 * ── WHY THE PENDING FIGURE IS A QUERY AND NOT A BALANCE ───────────────────
 *
 * Escrow accounts are per-reservation, not per-provider — escrow belongs to a
 * booking, not to a person (`LedgerOwnerType.RESERVATION`). So there is no
 * single account whose balance is "this provider's pending money", and it has
 * to be summed across the bookings that are past but not yet released. That
 * sum is deliberately computed with the SAME predicate the payout runner uses
 * to decide what is payable, so the number a provider sees as "pending" is
 * exactly what will move at the next run — not an optimistic superset of it.
 */
@Injectable()
export class EarningsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly payoutAccounts: PayoutAccountService,
  ) {}

  async getForProvider(
    providerId: string,
    now: Date = new Date(),
  ): Promise<EarningsResponse> {
    const [availableRial, pendingRial, paidOutRial, platformFeeRial, account] =
      await Promise.all([
        this.ledger.getWalletBalance(
          LedgerAccountKind.PROVIDER_WALLET,
          providerId,
        ),
        this.sumPendingEscrow(providerId),
        this.sumPaidOut(providerId),
        this.sumPlatformFee(providerId),
        this.payoutAccounts.get(providerId),
      ]);

    // Lifetime is a sum of the three positions rather than a fourth query.
    // They are disjoint by construction — money is in exactly one of escrow,
    // the wallet, or the bank — so adding them cannot double-count.
    const lifetimeRial = paidOutRial + availableRial + pendingRial;

    const payoutBlockedReason = !account
      ? ('no_account' as const)
      : !account.verifiedAt
        ? ('account_unverified' as const)
        : availableRial < 0
          ? ('negative_balance' as const)
          : null;

    return {
      pendingRial,
      availableRial,
      paidOutRial,
      lifetimeRial,
      platformFeeRial,
      // No date when there is nothing to pay out: a schedule for a run that
      // will move zero Rial is noise, and a provider who sees one and then
      // receives nothing on that day reads it as a broken promise.
      nextPayoutAt:
        availableRial > 0 && payoutBlockedReason === null
          ? nextPayoutRunAt(now).toISOString()
          : null,
      payoutReady: payoutBlockedReason === null && availableRial > 0,
      payoutBlockedReason,
    };
  }

  /**
   * Money held in escrow for this provider's appointments that have happened
   * but have not yet been released.
   *
   * The predicate mirrors `ReservationRepository.findPayableInPeriod` exactly
   * — settled amount recorded, a terminal-but-payable status, no payout line
   * item yet, and no unresolved dispute — minus its period bounds. That is the
   * point: "pending" must mean "will be paid at the next run", not "might be".
   */
  private async sumPendingEscrow(providerId: string): Promise<number> {
    const row = await this.dataSource
      .createQueryBuilder()
      .select('COALESCE(SUM(r.settlement_provider_payable_rial), 0)', 'total')
      .from('reservations', 'r')
      .leftJoin('disputes', 'd', 'd.reservation_id = r.id')
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.settlement_provider_payable_rial > 0')
      .andWhere('r.status IN (:...statuses)', {
        statuses: [
          ReservationStatus.COMPLETED,
          ReservationStatus.NO_SHOW_CLIENT,
          ReservationStatus.CANCELLED_CLIENT,
        ],
      })
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM payout_line_items pli WHERE pli.reservation_id = r.id)',
      )
      .andWhere(
        '(d.id IS NULL OR (d.status = :resolvedStatus AND d.resolution = :upheldResolution))',
        {
          resolvedStatus: DisputeStatus.RESOLVED,
          upheldResolution: DisputeResolution.UPHELD,
        },
      )
      .getRawOne<{ total: string }>();

    return Number(row?.total ?? 0);
  }

  private async sumPaidOut(providerId: string): Promise<number> {
    const row = await this.dataSource
      .createQueryBuilder()
      .select('COALESCE(SUM(p.total_amount_rial), 0)', 'total')
      .from('payouts', 'p')
      .where('p.provider_id = :providerId', { providerId })
      .andWhere('p.status = :status', { status: PayoutStatus.PAID })
      .getRawOne<{ total: string }>();

    return Number(row?.total ?? 0);
  }

  /**
   * What Vaghty has charged this provider: commission plus guarantee fees on
   * bookings that have settled.
   *
   * Read off the reservation snapshots rather than off the revenue ledger
   * accounts, because those accounts are platform-owned and not keyed by
   * provider — the ledger knows the platform earned it, not which provider it
   * came from. Restricted to settled bookings so the figure only ever counts
   * money that has actually changed hands.
   */
  private async sumPlatformFee(providerId: string): Promise<number> {
    const row = await this.dataSource
      .createQueryBuilder()
      .select('COALESCE(SUM(r.settlement_platform_fee_rial), 0)', 'total')
      .from('reservations', 'r')
      .where('r.provider_id = :providerId', { providerId })
      .andWhere('r.settlement_settled_at IS NOT NULL')
      .getRawOne<{ total: string }>();

    return Number(row?.total ?? 0);
  }
}
