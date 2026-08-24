import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Payout } from './entities/payout.entity';
import { PayoutRepository } from './repositories/payout.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { Reservation } from '../reservations/entities/reservation.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { PayoutPeriod, toPayoutPeriod } from './payout-period.util';
import { PayoutResponse } from './dto/payout.response';
import {
  AdminPayoutResponse,
  PayoutProviderContext,
} from './dto/admin-payout.response';
import { Paginated } from '../../common/dto/paginated.response';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  AuthSubjectType,
  NotificationTemplate,
  PayoutStatus,
} from '../../common/enums';
import { formatRial } from '../../common/utils/money.util';

export interface PayoutAggregationResult {
  /** Both newly-created payouts AND payouts that already existed for that (provider, period) pair. */
  payouts: Payout[];
  createdCount: number;
  alreadyExistingCount: number;
  /** Total payable reservations found this run — informational only (may exceed what actually got a NEW payout, since some belong to already-existing payouts). */
  reservationsAggregated: number;
}

/**
 * The payout money-out loop (docs/roadmap.md §14). `runAggregation` is the
 * one true implementation of the §14.1 algorithm — called by the cron
 * processor (queue/processors/payouts.processor.ts) with the semi-monthly
 * closed window, and by an admin's on-demand run with an explicit period, so
 * the aggregation rules can never drift between the two call sites.
 */
@Injectable()
export class PayoutsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly payoutRepository: PayoutRepository,
    private readonly reservationRepository: ReservationRepository,
    private readonly notificationsService: NotificationsService,
  ) {}

  /**
   * Groups payable reservations by provider; a provider that already has a
   * payout for this exact period is skipped (idempotent re-runs — same rule
   * whether the caller is the cron or a re-triggered admin run of the same
   * window). Never notifies anyone here — nothing has been paid yet, only
   * recorded as pending (docs/roadmap.md §14.1.3).
   */
  async runAggregation(period: PayoutPeriod): Promise<PayoutAggregationResult> {
    const payable = await this.reservationRepository.findPayableInPeriod(
      period.periodStartUtc.toISOString(),
      period.periodEndUtc.toISOString(),
    );

    const byProvider = new Map<string, Reservation[]>();
    for (const reservation of payable) {
      const list = byProvider.get(reservation.providerId) ?? [];
      list.push(reservation);
      byProvider.set(reservation.providerId, list);
    }

    const payouts: Payout[] = [];
    let createdCount = 0;
    let alreadyExistingCount = 0;

    for (const [providerId, reservations] of byProvider) {
      const existing = await this.payoutRepository.findByProviderAndPeriod(
        providerId,
        period.periodStartDate,
        period.periodEndDate,
      );
      if (existing) {
        payouts.push(existing);
        alreadyExistingCount++;
        continue;
      }

      const payout = await this.dataSource.transaction((em) =>
        this.payoutRepository.insertWithLineItems(
          {
            providerId,
            periodStart: period.periodStartDate,
            periodEnd: period.periodEndDate,
          },
          reservations.map((r) => ({
            reservationId: r.id,
            amountRial: r.totalPriceRial,
          })),
          em,
        ),
      );
      payouts.push(payout);
      createdCount++;
    }

    return {
      payouts,
      createdCount,
      alreadyExistingCount,
      reservationsAggregated: payable.length,
    };
  }

  /** Provider self-service: GET /providers/me/payouts. */
  async listForProvider(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<Paginated<PayoutResponse>> {
    const [rows, total] = await this.payoutRepository.listByProviderPaged(
      providerId,
      page,
      limit,
    );
    return Paginated.of(
      rows.map((r) => PayoutResponse.fromEntity(r)),
      total,
      { page, limit },
    );
  }

  /**
   * Admin preview: GET /admin/payouts. Read-only, so an inverted period
   * just returns an empty list — no need for the same order check runAdHoc
   * enforces, since nothing here can produce an incorrect side effect.
   */
  async previewByPeriod(
    periodStart: string,
    periodEnd: string,
    status?: PayoutStatus,
  ): Promise<AdminPayoutResponse[]> {
    const rows = await this.payoutRepository.listByPeriod(
      periodStart,
      periodEnd,
      status,
    );
    return this.withProviderContext(rows);
  }

  /** Admin ad hoc trigger: POST /admin/payouts/run. */
  async runAdHoc(
    periodStart: string,
    periodEnd: string,
  ): Promise<AdminPayoutResponse[]> {
    if (periodStart >= periodEnd) {
      throw new DomainException('VALIDATION_ERROR');
    }
    const result = await this.runAggregation(
      toPayoutPeriod(periodStart, periodEnd),
    );
    return this.withProviderContext(result.payouts);
  }

  /**
   * Attach who each payout is for, and whether it may be sent.
   *
   * One query for the whole batch, keyed by provider id — the console renders
   * a period at a time and a per-row lookup would be an N+1 on the screen
   * where an operator is moving fastest.
   *
   * A provider whose context is missing entirely cannot happen through a
   * foreign key, but if it ever did the row would be rendered blocked rather
   * than silently payable: an unknown provider is not a payable one.
   */
  private async withProviderContext(
    payouts: Payout[],
  ): Promise<AdminPayoutResponse[]> {
    const contexts = await this.payoutRepository.findProviderContexts([
      ...new Set(payouts.map((payout) => payout.providerId)),
    ]);
    return payouts.map((payout) =>
      AdminPayoutResponse.fromEntity(
        payout,
        contexts.get(payout.providerId) ?? UNKNOWN_PROVIDER,
      ),
    );
  }

  /**
   * POST /admin/payouts/:id/mark-paid, called after the admin has made the
   * real bank transfer by hand. Idempotent: an already-paid payout returns
   * unchanged and does NOT re-send the SMS — a retried admin click must
   * never double-notify a provider that the money already arrived.
   */
  async markPaid(payoutId: string): Promise<AdminPayoutResponse> {
    const payout = await this.payoutRepository.findByIdWithLineItems(payoutId);
    if (!payout) {
      throw new DomainException('NOT_FOUND');
    }
    if (payout.status === PayoutStatus.PAID) {
      return (await this.withProviderContext([payout]))[0];
    }

    const updated = await this.payoutRepository.markPaid(payoutId);
    // Reuse the already-loaded lineItems rather than a third query — only
    // status/paidAt change as a result of markPaid.
    payout.status = updated.status;
    payout.paidAt = updated.paidAt;

    await this.notificationsService.notify({
      recipientType: AuthSubjectType.PROVIDER,
      recipientId: payout.providerId,
      template: NotificationTemplate.PAYOUT_SENT,
      params: {
        periodStart: payout.periodStart,
        periodEnd: payout.periodEnd,
        amount: formatRial(payout.totalAmountRial),
      },
    });

    return (await this.withProviderContext([payout]))[0];
  }
}

/**
 * The fallback for a payout whose provider row cannot be read.
 *
 * Unreachable through the foreign key, and deliberately not an exception: one
 * unreadable row must not blank the whole batch an operator is working. It
 * reads as blocked, because the safe reading of «we cannot tell you who this
 * is» is not «send them money».
 */
const UNKNOWN_PROVIDER: PayoutProviderContext = {
  displayName: '—',
  phone: '',
  walletBalanceRial: 0,
  blockedReason: 'no_account',
};
