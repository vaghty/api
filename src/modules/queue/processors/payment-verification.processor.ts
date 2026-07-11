import { Inject, Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { DataSource } from 'typeorm';
import { QUEUES } from '../queue.constants';
import { PaymentRepository } from '../../payments/repositories/payment.repository';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
} from '../../../common/interfaces/payment-provider.interface';
import { PaymentStatus } from '../../../common/enums';

interface PaymentVerificationJobData {
  paymentId: string;
}

/**
 * Retries a gateway verify() call after a transient failure at callback
 * time. Only re-runs the payment-side truth (succeeded/failed) — Phase
 * 12.5's shared "confirm routine" (reservation held→confirmed, contact-
 * exchange SMS, reminder + outcome-default scheduling) plugs in here once
 * it exists, called from both this processor and the payment callback
 * handler so the two paths can never drift out of sync. Until then, marking
 * the Payment row succeeded keeps it truthful even though the reservation
 * side isn't wired up yet.
 */
@Processor(QUEUES.PAYMENT_VERIFICATION)
export class PaymentVerificationProcessor extends WorkerHost {
  private readonly logger = new Logger(PaymentVerificationProcessor.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly paymentRepository: PaymentRepository,
    @Inject(PAYMENT_PROVIDER) private readonly paymentProvider: PaymentProvider,
  ) {
    super();
  }

  async process(job: Job<PaymentVerificationJobData>): Promise<void> {
    const { paymentId } = job.data;
    const payment = await this.paymentRepository.findById(paymentId);
    if (!payment || payment.status !== PaymentStatus.PENDING) {
      // Already resolved by the callback (or a previous run of this job) —
      // idempotent no-op.
      return;
    }

    const result = await this.paymentProvider.verify({
      authority: payment.gatewayReference,
      amount: payment.amountRial,
    });

    if (result.ok) {
      await this.dataSource.transaction((em) =>
        this.paymentRepository.markSucceeded(
          payment.id,
          result.refId ?? payment.gatewayReference,
          em,
        ),
      );
      this.logger.log(`Payment ${paymentId} verified on retry.`);
      return;
    }

    if (result.transient) {
      // Rethrow so BullMQ's own attempts/backoff (queue.module.ts) retries.
      throw new Error(
        `Transient payment verification failure for payment ${paymentId} — will retry.`,
      );
    }

    await this.paymentRepository.markFailed(payment.id);
    this.logger.warn(`Payment ${paymentId} verification hard-failed.`);
  }
}
