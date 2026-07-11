import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { DataSource } from 'typeorm';
import { QUEUES } from '../queue.constants';
import { ReservationRepository } from '../../reservations/repositories/reservation.repository';
import { PayoutRepository } from '../../payouts/repositories/payout.repository';
import { computeClosedPayoutPeriod } from '../../payouts/payout-period.util';
import { Reservation } from '../../reservations/entities/reservation.entity';

/**
 * Cron-driven only — there is no producer for this queue (nothing enqueues
 * it dynamically; QueueModule registers the one repeatable job at boot from
 * `PAYOUT_CRON`). Computes its own period boundary from "now" every time it
 * fires rather than trusting a static repeatable-job payload, which is what
 * lets the same repeatable definition correctly close out a different
 * window on the 1st versus the 15th.
 *
 * Implements the real docs/roadmap.md §14.1 aggregation algorithm — every
 * repository method it needs already exists — but creates PENDING payouts
 * only. It never moves money and never sets status='paid'; that stays the
 * admin's action (Phase 14).
 */
@Processor(QUEUES.PAYOUTS)
export class PayoutsProcessor extends WorkerHost {
  private readonly logger = new Logger(PayoutsProcessor.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reservationRepository: ReservationRepository,
    private readonly payoutRepository: PayoutRepository,
  ) {
    super();
  }

  async process(): Promise<void> {
    const period = computeClosedPayoutPeriod(new Date());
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

    let created = 0;
    for (const [providerId, reservations] of byProvider) {
      // Idempotent re-run guard: a (provider, period) pair is aggregated at
      // most once, so a re-fired or manually re-triggered run never
      // duplicates a payout that already exists for this window.
      const existing = await this.payoutRepository.findByProviderAndPeriod(
        providerId,
        period.periodStartDate,
        period.periodEndDate,
      );
      if (existing) {
        continue;
      }

      await this.dataSource.transaction((em) =>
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
      created++;
    }

    this.logger.log(
      `Payout aggregation ${period.periodStartDate}–${period.periodEndDate}: ` +
        `${byProvider.size} provider(s) payable, ${created} payout(s) created, ${payable.length} reservation(s) aggregated.`,
    );
  }
}
