import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Payout } from './entities/payout.entity';
import { PayoutLineItem } from './entities/payout-line-item.entity';
import { PayoutRepository } from './repositories/payout.repository';
import { PayoutLineItemRepository } from './repositories/payout-line-item.repository';

/**
 * Owns the payout batching tables. Exports both repositories so the future
 * payouts service (Phase 14) and admin module (Phase 15) can depend on them
 * without re-registering these entities themselves.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Payout, PayoutLineItem])],
  providers: [PayoutRepository, PayoutLineItemRepository],
  exports: [PayoutRepository, PayoutLineItemRepository],
})
export class PayoutsModule {}
