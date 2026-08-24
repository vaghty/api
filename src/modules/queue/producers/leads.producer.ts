import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

/**
 * Enqueues the operator notification for an already-persisted Lead row.
 * Retry policy lives on the queue's defaultJobOptions, not here — this class
 * only ever adds the job. Same shape as SmsProducer.
 */
@Injectable()
export class LeadsProducer {
  constructor(@InjectQueue(QUEUES.LEADS) private readonly queue: Queue) {}

  async enqueue(leadId: string): Promise<void> {
    await this.queue.add(
      'notify-operator',
      { leadId },
      // Deterministic id: a double-submitted form that somehow produced two
      // enqueues for one row sends once.
      { jobId: jobIds.leadNotification(leadId) },
    );
  }
}
