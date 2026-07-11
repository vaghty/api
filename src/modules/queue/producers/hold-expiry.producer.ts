import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

/**
 * Schedules/cancels the delayed job that expires an unpaid reservation hold.
 * Producers only add/remove jobs — the actual expiry decision (is the
 * reservation still `held`?) lives entirely in the processor, which is the
 * one place idempotency against a cancel-vs-fire race is enforced.
 */
@Injectable()
export class HoldExpiryProducer {
  private readonly logger = new Logger(HoldExpiryProducer.name);

  constructor(@InjectQueue(QUEUES.HOLD_EXPIRY) private readonly queue: Queue) {}

  /** `delayMs` is computed by the caller from `HOLD_TTL_SECONDS` — this class has no opinion on the hold duration. */
  async schedule(reservationId: string, delayMs: number): Promise<void> {
    await this.queue.add(
      'expire-hold',
      { reservationId },
      { jobId: jobIds.holdExpiry(reservationId), delay: delayMs },
    );
  }

  /**
   * Called when a hold is paid/confirmed or explicitly released early. If the
   * job already became active (the expiry fired at the exact moment this
   * call landed), `remove()` throws — swallowed here because the processor's
   * own "still held?" check is the real safety net for that race, not this
   * removal succeeding.
   */
  async cancel(reservationId: string): Promise<void> {
    const job = await this.queue.getJob(jobIds.holdExpiry(reservationId));
    if (!job) {
      return;
    }
    try {
      await job.remove();
    } catch (error) {
      this.logger.warn(
        `Could not remove hold-expiry job for reservation ${reservationId} (likely already active): ${(error as Error).message}`,
      );
    }
  }
}
