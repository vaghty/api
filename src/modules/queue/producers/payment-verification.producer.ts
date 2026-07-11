import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUES, jobIds } from '../queue.constants';

/**
 * Enqueues a retry of the server-to-server gateway verify call after a
 * transient failure. The retry cadence (attempts/exponential backoff) is
 * the queue's `defaultJobOptions` (queue.module.ts) — this class just adds
 * the job once; BullMQ owns re-running it.
 */
@Injectable()
export class PaymentVerificationProducer {
  constructor(
    @InjectQueue(QUEUES.PAYMENT_VERIFICATION) private readonly queue: Queue,
  ) {}

  async scheduleRetry(paymentId: string): Promise<void> {
    await this.queue.add(
      'verify-payment',
      { paymentId },
      { jobId: jobIds.paymentVerify(paymentId) },
    );
  }
}
