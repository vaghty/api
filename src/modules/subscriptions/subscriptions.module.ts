import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SubscriptionPlan } from './entities/subscription-plan.entity';
import { ProviderSubscription } from './entities/provider-subscription.entity';
import { ProviderCreditEntry } from './entities/provider-credit-entry.entity';
import { ProviderCreditBalance } from './entities/provider-credit-balance.entity';
import { SubscriptionPlanRepository } from './repositories/subscription-plan.repository';
import { ProviderSubscriptionRepository } from './repositories/provider-subscription.repository';
import { ProviderCreditRepository } from './repositories/provider-credit.repository';
import { SubscriptionsService } from './subscriptions.service';
import { CreditsService } from './credits.service';
import { EntitlementsService } from './entitlements.service';
import { SubscriptionsController } from './subscriptions.controller';
import { LedgerModule } from '../ledger/ledger.module';

/**
 * Plans, credits, and entitlements (revenue doc §5.2–5.3).
 *
 * Shipped behind FEATURE_SUBSCRIPTIONS / FEATURE_SMS_PACKAGES: with the
 * flags off, EntitlementsService grants everything and CreditsService meters
 * nothing, so importing this module changes no existing behaviour.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SubscriptionPlan,
      ProviderSubscription,
      ProviderCreditEntry,
      ProviderCreditBalance,
    ]),
    forwardRef(() => LedgerModule),
  ],
  controllers: [SubscriptionsController],
  providers: [
    SubscriptionPlanRepository,
    ProviderSubscriptionRepository,
    ProviderCreditRepository,
    SubscriptionsService,
    CreditsService,
    EntitlementsService,
  ],
  exports: [SubscriptionsService, CreditsService, EntitlementsService],
})
export class SubscriptionsModule {}
