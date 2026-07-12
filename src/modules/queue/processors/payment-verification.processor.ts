import { Inject, Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { QUEUES } from '../queue.constants';
import { PaymentRepository } from '../../payments/repositories/payment.repository';
import { ReservationsService } from '../../reservations/reservations.service';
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
 * time. On success, hands off to ReservationsService.confirmPayment — the
 * SAME "confirm routine" the payment callback calls (docs/roadmap.md
 * §12.5) — so a payment that verifies on a retry gets exactly the same
 * reservation-side treatment (held/cancelled_client -> confirmed, contact
 * SMS, reminder + outcome-default scheduling) as one that verifies on the
 * first callback. confirmPayment is idempotent under its own row lock, so
 * this can never double-confirm a reservation the callback already did.
 */
@Processor(QUEUES.PAYMENT_VERIFICATION)
export class PaymentVerificationProcessor extends WorkerHost {
  private readonly logger = new Logger(PaymentVerificationProcessor.name);

  constructor(
    private readonly paymentRepository: PaymentRepository,
    private readonly reservationsService: ReservationsService,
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
      await this.reservationsService.confirmPayment({
        reservationId: payment.reservationId,
        paymentId: payment.id,
        refId: result.refId ?? payment.gatewayReference,
      });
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
