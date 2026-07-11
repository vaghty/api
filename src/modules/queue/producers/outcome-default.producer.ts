import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

/**
 * Schedules the job that silently defaults an unmarked confirmed reservation
 * to `completed` once the provider's outcome-recording window closes
 * (docs/uranium.md §6 — silence defaults to "completed", never to an
 * unresolved limbo state, since the provider is the one being paid).
 */
@Injectable()
export class OutcomeDefaultProducer {
  private readonly logger = new Logger(OutcomeDefaultProducer.name);

  constructor(
    @InjectQueue(QUEUES.OUTCOME_DEFAULT) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async schedule(
    reservationId: string,
    endTimeUtc: Date,
    now: Date = new Date(),
  ): Promise<void> {
    const windowHours = this.config.getOrThrow<number>('outcome.windowHours');
    const fireAtMs = endTimeUtc.getTime() + windowHours * 3_600_000;
    const delay = Math.max(0, fireAtMs - now.getTime());
    await this.queue.add(
      'default-outcome',
      { reservationId },
      { jobId: jobIds.outcomeDefault(reservationId), delay },
    );
  }

  /** Called when the provider records an outcome themselves before the window closes. */
  async cancel(reservationId: string): Promise<void> {
    const job = await this.queue.getJob(jobIds.outcomeDefault(reservationId));
    if (!job) {
      return;
    }
    try {
      await job.remove();
    } catch (error) {
      this.logger.warn(
        `Could not remove outcome-default job for reservation ${reservationId}: ${(error as Error).message}`,
      );
    }
  }
}
