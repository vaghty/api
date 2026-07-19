import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { CalendarService } from './calendar.service';
import {
  CalendarFeedAdminController,
  CalendarFeedController,
} from './calendar.controller';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';

/**
 * iCalendar subscription feed. Depends on ProvidersModule and
 * ReservationsModule for their repositories rather than re-registering the
 * entities here, per docs/roadmap.md §C.6. PublicThrottlerGuard is listed as
 * a provider because CalendarFeedController references it by class in
 * @UseGuards(), which Nest resolves through this module's own DI container.
 */
@Module({
  imports: [ProvidersModule, ReservationsModule],
  controllers: [CalendarFeedController, CalendarFeedAdminController],
  providers: [CalendarService, PublicThrottlerGuard],
})
export class CalendarModule {}
