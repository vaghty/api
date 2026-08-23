import { Module, forwardRef, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PAYMENT_GATEWAY } from '../../common/interfaces/payment-gateway.port';
import { PAYOUT_GATEWAY } from '../../common/interfaces/payout.port';
import { REFUND_GATEWAY } from '../../common/interfaces/refund.port';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { Payment } from './entities/payment.entity';
import { PaymentRepository } from './repositories/payment.repository';
import { RefundRequest } from './entities/refund-request.entity';
import { RefundRequestRepository } from './repositories/refund-request.repository';
import { RefundService } from './refund.service';
import { LedgerModule } from '../ledger/ledger.module';
import { MockPaymentProvider } from './adapters/mock-payment.provider';
import { ZarinpalPaymentProvider } from './adapters/zarinpal.provider';
import { VandarCredential } from './vandar/entities/vandar-credential.entity';
import { VandarCredentialRepository } from './vandar/repositories/vandar-credential.repository';
import { VandarTokenService } from './vandar/vandar-token.service';
import { VandarHttpClient } from './vandar/vandar-http.client';
import { VandarGatewayAdapter } from './vandar/adapters/vandar-gateway.adapter';
import { VandarPayoutAdapter } from './vandar/adapters/vandar-payout.adapter';
import { VandarRefundAdapter } from './vandar/adapters/vandar-refund.adapter';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { ReservationsModule } from '../reservations/reservations.module';
import { QueueModule } from '../queue/queue.module';

/**
 * Owns the payments table, the three bound gateway ports, and the payment
 * HTTP surface (callback + lookup).
 *
 * **The factory below fails fast on an unknown provider name, deliberately.**
 * It used to read `provider === 'zarinpal' ? zarinpal : mock`, which meant a
 * typo, an unset variable, or the perfectly reasonable `PAYMENT_PROVIDER=vandar`
 * all silently resolved to the in-memory mock — a service that boots clean,
 * takes bookings, and collects no money, with nothing in the logs to say so
 * (docs/api-gap.md §2.1 B). An explicit map turns that into a boot crash.
 *
 * Capture, payout and refund are three separate tokens because gateways
 * implement them independently: Zarinpal has no settlement or refund API at
 * all, and Vandar provisions each product per account. Binding a payout port
 * to a gateway that cannot pay out would only defer the failure to the first
 * real payout run.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Payment, VandarCredential, RefundRequest]),
    forwardRef(() => ReservationsModule),
    forwardRef(() => QueueModule),
    LedgerModule,
  ],
  controllers: [PaymentsController],
  providers: [
    PaymentRepository,
    RefundRequestRepository,
    RefundService,
    MockPaymentProvider,
    ZarinpalPaymentProvider,
    VandarCredentialRepository,
    VandarTokenService,
    VandarHttpClient,
    VandarGatewayAdapter,
    VandarPayoutAdapter,
    VandarRefundAdapter,
    PublicThrottlerGuard,
    {
      provide: PAYMENT_GATEWAY,
      useFactory: (
        config: ConfigService,
        mock: MockPaymentProvider,
        zarinpal: ZarinpalPaymentProvider,
        vandar: VandarGatewayAdapter,
      ) => {
        const name = config.getOrThrow<string>('payment.provider');
        const bound = { mock, zarinpal, vandar }[name];
        if (!bound) {
          throw new Error(
            `PAYMENT_PROVIDER="${name}" is not a known gateway. ` +
              `Expected one of: mock, zarinpal, vandar.`,
          );
        }
        return bound;
      },
      inject: [
        ConfigService,
        MockPaymentProvider,
        ZarinpalPaymentProvider,
        VandarGatewayAdapter,
      ],
    },
    {
      // Only Vandar can pay out. Under any other gateway the port is absent
      // rather than stubbed, so a payout attempt fails at the injection point
      // instead of at the bank.
      provide: PAYOUT_GATEWAY,
      useFactory: (config: ConfigService, vandar: VandarPayoutAdapter) =>
        config.getOrThrow<string>('payment.provider') === 'vandar'
          ? vandar
          : null,
      inject: [ConfigService, VandarPayoutAdapter],
    },
    {
      provide: REFUND_GATEWAY,
      useFactory: (config: ConfigService, vandar: VandarRefundAdapter) =>
        config.getOrThrow<string>('payment.provider') === 'vandar'
          ? vandar
          : null,
      inject: [ConfigService, VandarRefundAdapter],
    },
    PaymentsService,
  ],
  exports: [
    PaymentRepository,
    // Exported for AdminService's payments list, which needs the already-
    // refunded total per row. It is read-only there; RefundService remains
    // the only thing that writes this table.
    RefundRequestRepository,
    PAYMENT_GATEWAY,
    PAYOUT_GATEWAY,
    REFUND_GATEWAY,
    PaymentsService,
    VandarTokenService,
    RefundService,
  ],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly config: ConfigService,
    private readonly tokens: VandarTokenService,
  ) {}

  /**
   * Seed the stored Vandar token pair from env on first boot. Idempotent and
   * never overwrites a rotated pair — see VandarCredentialRepository.seedIfAbsent
   * for why overwriting would be an outage rather than a refresh.
   */
  async onModuleInit(): Promise<void> {
    if (this.config.getOrThrow<string>('payment.provider') === 'vandar') {
      await this.tokens.bootstrap();
    }
  }
}
