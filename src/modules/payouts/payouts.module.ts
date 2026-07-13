import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Payout } from './entities/payout.entity';
import { PayoutLineItem } from './entities/payout-line-item.entity';
import { PayoutRepository } from './repositories/payout.repository';
import { PayoutLineItemRepository } from './repositories/payout-line-item.repository';
import { PayoutsService } from './payouts.service';
import { PayoutsController } from './payouts.controller';
import { ReservationsModule } from '../reservations/reservations.module';
import { NotificationsModule } from '../notifications/notifications.module';

/**
 * Owns the payout batching tables plus the Phase 14 aggregation/mark-paid
 * logic and its HTTP surface (provider payout history, admin
 * preview/run/mark-paid — docs/roadmap.md §14.2). Exports both repositories
 * (kept for parity with the Phase 1/2 shape) and PayoutsService, which the
 * queue's PayoutsProcessor depends on to run the cron-driven aggregation
 * through the exact same code path as an admin's ad hoc run.
 *
 * Imports ReservationsModule (for ReservationRepository.findPayableInPeriod)
 * wrapped in forwardRef(), mirroring the identical precedent already set by
 * ProvidersModule: ReservationsModule transitively imports
 * forwardRef(() => QueueModule), and QueueModule now imports this module
 * (see queue.module.ts), so this edge sits on that same cycle. Imports
 * NotificationsModule (for NotificationsService.notify) plainly — it never
 * imports ReservationsModule or PayoutsModule, so that edge stays
 * one-directional, exactly as ReservationsModule's own header comment
 * explains for its identical NotificationsModule import.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Payout, PayoutLineItem]),
    forwardRef(() => ReservationsModule),
    NotificationsModule,
  ],
  controllers: [PayoutsController],
  providers: [PayoutRepository, PayoutLineItemRepository, PayoutsService],
  exports: [PayoutRepository, PayoutLineItemRepository, PayoutsService],
})
export class PayoutsModule {}
