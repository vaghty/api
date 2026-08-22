import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Payout } from './entities/payout.entity';
import { PayoutLineItem } from './entities/payout-line-item.entity';
import { ProviderPayoutAccount } from './entities/provider-payout-account.entity';
import { VandarSettlement } from './entities/vandar-settlement.entity';
import { VandarWebhookEvent } from './entities/vandar-webhook-event.entity';
import { PayoutRepository } from './repositories/payout.repository';
import { PayoutLineItemRepository } from './repositories/payout-line-item.repository';
import { ProviderPayoutAccountRepository } from './repositories/provider-payout-account.repository';
import { VandarSettlementRepository } from './repositories/vandar-settlement.repository';
import { VandarWebhookEventRepository } from './repositories/vandar-webhook-event.repository';
import { PayoutsService } from './payouts.service';
import { EarningsService } from './earnings.service';
import { PayoutAccountService } from './payout-account.service';
import { PayoutExecutionService } from './payout-execution.service';
import { SettlementReconcilerService } from './settlement-reconciler.service';
import { PayoutsController } from './payouts.controller';
import { PayoutAccountController } from './payout-account.controller';
import { VandarWebhookController } from './vandar-webhook.controller';
import { ReservationsModule } from '../reservations/reservations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { LedgerModule } from '../ledger/ledger.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { PaymentsModule } from '../payments/payments.module';
import { PaymentCallbackThrottlerGuard } from '../../common/guards/payment-callback-throttler.guard';

/**
 * Getting a provider's money to their bank.
 *
 * The old batching logic (PayoutsService) is kept for its read surface —
 * provider history and the admin preview — but the money now moves through
 * PayoutExecutionService, which drains wallet balances rather than
 * aggregating reservations. The reason is in docs/api-gap.md §2.1: the
 * aggregation filtered on a column nothing ever wrote, so it found no rows
 * on every scheduled run and paid nobody, silently.
 *
 * PaymentsModule is imported for the PAYOUT_GATEWAY binding; it is @Optional
 * at the injection points, because only Vandar can pay out and a mock or
 * Zarinpal deployment must still boot.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Payout,
      PayoutLineItem,
      ProviderPayoutAccount,
      VandarSettlement,
      VandarWebhookEvent,
    ]),
    forwardRef(() => ReservationsModule),
    NotificationsModule,
    LedgerModule,
    PlatformSettingsModule,
    forwardRef(() => PaymentsModule),
  ],
  controllers: [
    PayoutsController,
    PayoutAccountController,
    VandarWebhookController,
  ],
  providers: [
    PayoutRepository,
    PayoutLineItemRepository,
    ProviderPayoutAccountRepository,
    VandarSettlementRepository,
    VandarWebhookEventRepository,
    PayoutsService,
    EarningsService,
    PayoutAccountService,
    PayoutExecutionService,
    SettlementReconcilerService,
    PaymentCallbackThrottlerGuard,
  ],
  exports: [
    PayoutRepository,
    PayoutLineItemRepository,
    PayoutsService,
    EarningsService,
    PayoutExecutionService,
    SettlementReconcilerService,
  ],
})
export class PayoutsModule {}
