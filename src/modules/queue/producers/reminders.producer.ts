import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

type ReminderKind = 't24' | 't2';

const OFFSET_MINUTES: Record<ReminderKind, number> = {
  t24: 24 * 60,
  t2: 2 * 60,
};

/**
 * Schedules the T-24h and T-2h reminder jobs for a confirmed reservation.
 * `now` is an explicit parameter (never `Date.now()` internally) so the
 * "skip an already-past fire time" decision stays testable — docs/roadmap.md
 * §C.2.
 */
@Injectable()
export class RemindersProducer {
  private readonly logger = new Logger(RemindersProducer.name);

  constructor(@InjectQueue(QUEUES.REMINDERS) private readonly queue: Queue) {}

  async scheduleBoth(
    reservationId: string,
    startTimeUtc: Date,
    now: Date = new Date(),
  ): Promise<void> {
    await this.scheduleOne(reservationId, 't24', startTimeUtc, now);
    await this.scheduleOne(reservationId, 't2', startTimeUtc, now);
  }

  /**
   * A booking made less than the offset ahead of its own start time (e.g. a
   * booking 90 minutes out has no valid T-2h moment) simply never gets that
   * job — there is nothing to fire, so nothing is scheduled, rather than
   * scheduling a job with a negative/zero delay.
   */
  private async scheduleOne(
    reservationId: string,
    kind: ReminderKind,
    startTimeUtc: Date,
    now: Date,
  ): Promise<void> {
    const fireAtMs = startTimeUtc.getTime() - OFFSET_MINUTES[kind] * 60_000;
    const delay = fireAtMs - now.getTime();
    if (delay <= 0) {
      return;
    }
    await this.queue.add(
      'send-reminder',
      { reservationId, kind },
      { jobId: jobIds.reminder(reservationId, kind), delay },
    );
  }

  /** Called on cancel/reschedule. Tolerates either job never having existed (skipped as infeasible) or already firing. */
  async cancelBoth(reservationId: string): Promise<void> {
    await Promise.all(
      (['t24', 't2'] as const).map((kind) =>
        this.cancelOne(reservationId, kind),
      ),
    );
  }

  private async cancelOne(
    reservationId: string,
    kind: ReminderKind,
  ): Promise<void> {
    const job = await this.queue.getJob(jobIds.reminder(reservationId, kind));
    if (!job) {
      return;
    }
    try {
      await job.remove();
    } catch (error) {
      this.logger.warn(
        `Could not remove ${kind} reminder for reservation ${reservationId}: ${(error as Error).message}`,
      );
    }
  }
}
