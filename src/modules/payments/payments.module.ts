import { Module, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PAYMENT_PROVIDER } from '../../common/interfaces/payment-provider.interface';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { Payment } from './entities/payment.entity';
import { PaymentRepository } from './repositories/payment.repository';
import { MockPaymentProvider } from './adapters/mock-payment.provider';
import { ZarinpalPaymentProvider } from './adapters/zarinpal.provider';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { ReservationsModule } from '../reservations/reservations.module';
import { QueueModule } from '../queue/queue.module';

/**
 * Owns the payments table, the bound PAYMENT_PROVIDER gateway adapter, and
 * the payment HTTP surface (callback + lookup). PAYMENT_PROVIDER is now
 * config-driven: MockPaymentProvider and ZarinpalPaymentProvider are both
 * registered as plain providers (Nest instantiates both regardless of which
 * one is selected — see ZarinpalPaymentProvider's own header comment on why
 * its constructor stays lazy/config-free), and the factory below binds
 * whichever one PAYMENT_PROVIDER names.
 *
 * Phase 12 ends this module's "confirmed leaf" status from Phase 11: the
 * payment callback (PaymentsService.handleCallback) needs to hand a verified
 * payment off to ReservationsService.confirmPayment (the reservation-side
 * "confirm routine", docs/roadmap.md §12.5) and to schedule a verify retry
 * via QueueModule's PaymentVerificationProducer — and "no queue access in a
 * controller, ever" (§C.1) means that scheduling call has to live in
 * PaymentsService, not the controller. Both are genuine two-way edges
 * (ReservationsService already calls PaymentsService.createSession; QueueModule
 * already imports this module for its processors), resolved with forwardRef()
 * on both sides of each edge — see ReservationsModule's and QueueModule's own
 * imports.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Payment]),
    forwardRef(() => ReservationsModule),
    forwardRef(() => QueueModule),
  ],
  controllers: [PaymentsController],
  providers: [
    PaymentRepository,
    MockPaymentProvider,
    ZarinpalPaymentProvider,
    PublicThrottlerGuard,
    {
      provide: PAYMENT_PROVIDER,
      useFactory: (
        config: ConfigService,
        mock: MockPaymentProvider,
        zarinpal: ZarinpalPaymentProvider,
      ) => (config.get('payment.provider') === 'zarinpal' ? zarinpal : mock),
      inject: [ConfigService, MockPaymentProvider, ZarinpalPaymentProvider],
    },
    PaymentsService,
  ],
  exports: [PaymentRepository, PAYMENT_PROVIDER, PaymentsService],
})
export class PaymentsModule {}
