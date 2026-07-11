import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PAYMENT_PROVIDER } from '../../common/interfaces/payment-provider.interface';
import { Payment } from './entities/payment.entity';
import { PaymentRepository } from './repositories/payment.repository';
import { MockPaymentProvider } from './adapters/mock-payment.provider';
import { PaymentsService } from './payments.service';

/**
 * Owns the payments table and the bound PAYMENT_PROVIDER gateway adapter.
 * Exports PaymentRepository, PAYMENT_PROVIDER, and PaymentsService so the
 * reservations flow (confirm/callback/reschedule) and admin oversight can
 * depend on them without re-registering the entity or choosing a gateway
 * themselves. Has no imports of its own (in particular, never imports
 * ReservationsModule) — PaymentsService takes an already-loaded Reservation
 * as a plain parameter instead, which keeps this module a one-directional
 * leaf in the module graph.
 *
 * Phase 12 replaces this fixed useClass with a config-driven binding (Zarinpal
 * when PAYMENT_PROVIDER=zarinpal, mock otherwise) — no consumer changes, since
 * everyone depends on the PAYMENT_PROVIDER token, not the class.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Payment])],
  providers: [
    PaymentRepository,
    { provide: PAYMENT_PROVIDER, useClass: MockPaymentProvider },
    PaymentsService,
  ],
  exports: [PaymentRepository, PAYMENT_PROVIDER, PaymentsService],
})
export class PaymentsModule {}
