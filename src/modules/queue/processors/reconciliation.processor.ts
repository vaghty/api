import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { QUEUES } from '../queue.constants';
import { ReconciliationService } from '../../reconciliation/reconciliation.service';
import { CredibilityService } from '../../credibility/credibility.service';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service';
import { VisibilityService } from '../../visibility/visibility.service';

/**
 * The nightly financial housekeeping run: reconcile, then age everything
 * that ages.
 *
 * Cron-driven only, like the payouts processor — nothing enqueues this
 * dynamically. The four tasks share a job because they share a cadence and
 * none of them is worth its own queue; they are sequenced deliberately, with
 * reconciliation first so its verdict describes the books as the day left
 * them rather than as the sweeps just changed them.
 *
 * Every step is wrapped: one failing sweep must not skip the others. And a
 * reconciliation mismatch is deliberately not thrown — a mismatch is a
 * finding, not a job failure, and re-running an expensive check that would
 * reach the same conclusion helps nobody. Escalation is the persisted
 * verdict row, the error log, and the readiness probe.
 */
@Processor(QUEUES.RECONCILIATION)
export class ReconciliationProcessor extends WorkerHost {
  private readonly logger = new Logger(ReconciliationProcessor.name);

  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly credibility: CredibilityService,
    private readonly subscriptions: SubscriptionsService,
    private readonly visibility: VisibilityService,
  ) {
    super();
  }

  async process(): Promise<void> {
    await this.step('reconciliation', async () => {
      const { run, matched } = await this.reconciliation.reconcile();
      this.logger.log(
        `Reconciliation ${run.runDate}: ${run.status}` +
          (matched
            ? ''
            : ` (difference=${run.differenceRial ?? 'unknown'} Rial). ` +
              'Investigate before the next payout run.'),
      );
    });

    // Strikes have to age out of the rolling window even for clients who
    // have not booked since — without this sweep, a quiet client stays
    // penalised indefinitely.
    await this.step('credibility sweep', async () => {
      const refreshed = await this.credibility.recalculateStale();
      this.logger.log(`Credibility refreshed for ${refreshed} client(s).`);
    });

    await this.step('subscription renewals', async () => {
      const tally = await this.subscriptions.runRenewals();
      if (tally.renewed > 0 || tally.insufficient_funds > 0) {
        this.logger.log(
          `Subscriptions: ${tally.renewed} renewed, ` +
            `${tally.insufficient_funds} dropped to free for lack of funds.`,
        );
      }
    });

    await this.step('visibility retirement', async () => {
      const retired = await this.visibility.retireExhausted();
      if (retired > 0) {
        this.logger.log(`Retired ${retired} exhausted placement(s).`);
      }
    });
  }

  private async step(name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.logger.error(
        `Nightly ${name} failed: ${(error as Error).message}. ` +
          'The remaining steps still ran; the next tick retries this one.',
        (error as Error).stack,
      );
    }
  }
}
