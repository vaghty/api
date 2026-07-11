import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { AvailabilityService } from './availability.service';

/**
 * Wraps the pure availability.calculator.ts in a thin, DI-friendly service.
 * Depends on ProvidersModule (WorkingHoursRepository, ExceptionRepository)
 * and ReservationsModule (ReservationRepository) via their exported
 * repositories rather than re-registering those entities here — see
 * docs/roadmap.md §C.6. No controller: Phase 9's Public module is the HTTP
 * consumer of AvailabilityService; Phase 11's Reservations module calls
 * validateSlot() at hold-creation time.
 */
@Module({
  imports: [ProvidersModule, ReservationsModule],
  providers: [AvailabilityService],
  exports: [AvailabilityService],
})
export class AvailabilityModule {}
