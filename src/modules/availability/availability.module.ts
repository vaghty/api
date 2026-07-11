import { Module, forwardRef } from '@nestjs/common';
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
 * validateSlot() at hold-creation time — which is also why the
 * ReservationsModule import below is wrapped in forwardRef(): Phase 11 made
 * this a genuine two-way dependency (ReservationsModule now imports this
 * module back), and forwardRef() is required on both sides of that cycle.
 */
@Module({
  imports: [ProvidersModule, forwardRef(() => ReservationsModule)],
  providers: [AvailabilityService],
  exports: [AvailabilityService],
})
export class AvailabilityModule {}
