import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VisibilityPlacement } from './entities/visibility-placement.entity';
import { VisibilityPlacementRepository } from './repositories/visibility-placement.repository';
import { VisibilityService } from './visibility.service';
import { LedgerModule } from '../ledger/ledger.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

/**
 * Paid placement (revenue doc §5.1), behind FEATURE_VISIBILITY.
 *
 * No controller yet, deliberately: the public API has no search or listing
 * endpoint for placements to appear in, so selling them would be selling
 * space that does not exist. The service and the density cap are ready for
 * whoever builds ranking.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([VisibilityPlacement]),
    forwardRef(() => LedgerModule),
    SubscriptionsModule,
  ],
  providers: [VisibilityPlacementRepository, VisibilityService],
  exports: [VisibilityService],
})
export class VisibilityModule {}
