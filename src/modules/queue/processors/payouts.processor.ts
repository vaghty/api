import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { QUEUES } from '../queue.constants';
import { PayoutsService } from '../../payouts/payouts.service';
import { computeClosedPayoutPeriod } from '../../payouts/payout-period.util';

/**
 * Cron-driven only — there is no producer for this queue (nothing enqueues
 * it dynamically; QueueModule registers the one repeatable job at boot from
 * `PAYOUT_CRON`). Computes its own period boundary from "now" every time it
 * fires rather than trusting a static repeatable-job payload, which is what
 * lets the same repeatable definition correctly close out a different
 * window on the 1st versus the 15th.
 *
 * Delegates the actual docs/roadmap.md §14.1 algorithm to
 * PayoutsService.runAggregation — the exact same method an admin's ad hoc
 * POST /admin/payouts/run call uses — so the aggregation rules can never
 * drift between the cron path and the manual path. This processor's only
 * job is "compute the closed period, delegate, log."
 */
@Processor(QUEUES.PAYOUTS)
export class PayoutsProcessor extends WorkerHost {
  private readonly logger = new Logger(PayoutsProcessor.name);

  constructor(private readonly payoutsService: PayoutsService) {
    super();
  }

  async process(): Promise<void> {
    const period = computeClosedPayoutPeriod(new Date());
    const result = await this.payoutsService.runAggregation(period);

    this.logger.log(
      `Payout aggregation ${period.periodStartDate}–${period.periodEndDate}: ` +
        `${result.payouts.length} provider(s) payable ` +
        `(${result.createdCount} created, ${result.alreadyExistingCount} already existed), ` +
        `${result.reservationsAggregated} reservation(s) considered.`,
    );
  }
}
