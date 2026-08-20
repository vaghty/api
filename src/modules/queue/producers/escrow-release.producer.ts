import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

/**
 * Schedules — and cancels — the delayed release of a booking's escrow.
 *
 * Cancellation matters as much as scheduling: a dispute opened during the
 * window must stop the release, or the money would reach the provider while
 * the client is still contesting it and the platform would be clawing it back
 * afterwards.
 */
@Injectable()
export class EscrowReleaseProducer {
  private readonly logger = new Logger(EscrowReleaseProducer.name);

  constructor(
    @InjectQueue(QUEUES.ESCROW_RELEASE) private readonly queue: Queue,
  ) {}

  /** Deterministic job id, so a re-scheduled release replaces rather than duplicates. */
  async schedule(reservationId: string, delayMs: number): Promise<void> {
    await this.queue.add(
      'release',
      { reservationId },
      {
        delay: Math.max(delayMs, 0),
        jobId: jobIds.escrowRelease(reservationId),
      },
    );
  }

  async cancel(reservationId: string): Promise<void> {
    const job = await this.queue.getJob(jobIds.escrowRelease(reservationId));
    if (!job) {
      return;
    }
    try {
      await job.remove();
    } catch (error) {
      // Already running or already gone. The processor re-checks the
      // reservation's live state before moving anything, so losing this race
      // is safe rather than merely tolerable.
      this.logger.warn(
        `Could not remove escrow-release job for ${reservationId} (likely already active): ${(error as Error).message}`,
      );
    }
  }
}
