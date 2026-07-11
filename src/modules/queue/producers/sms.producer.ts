import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

/**
 * Enqueues the send for an already-persisted Notification row. Retry policy
 * (attempts/backoff) lives on the queue's `defaultJobOptions` (see
 * queue.module.ts), not here — this class only ever adds the job.
 */
@Injectable()
export class SmsProducer {
  constructor(@InjectQueue(QUEUES.SMS) private readonly queue: Queue) {}

  async enqueue(notificationId: string): Promise<void> {
    await this.queue.add(
      'send-sms',
      { notificationId },
      { jobId: jobIds.smsForNotification(notificationId) },
    );
  }
}
