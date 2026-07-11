import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Reservation } from './entities/reservation.entity';
import { ReservationLineItem } from './entities/reservation-line-item.entity';
import { Dispute } from './entities/dispute.entity';
import { ReservationRepository } from './repositories/reservation.repository';
import { ReservationLineItemRepository } from './repositories/reservation-line-item.repository';
import { DisputeRepository } from './repositories/dispute.repository';
import { ReservationStateMachine } from './reservation-state.machine';
import { SlotLockService } from './slot-lock.service';

/**
 * Owns the reservation lifecycle's tables: the reservation itself, its
 * service-selection snapshots, and client-filed disputes. Exports all three
 * repositories so payments/payouts/admin can depend on them without
 * re-registering these entities in their own forFeature.
 *
 * Also owns the two pieces of reservation-lifecycle machinery that don't
 * belong to any single table: `ReservationStateMachine` (the only place
 * `status` ever changes) and `SlotLockService` (the ephemeral Redis half of
 * the no-double-booking defense). Both are exported now because the Phase 10
 * queue processors (hold-expiry, outcome-default) already depend on them;
 * Phase 11's reservation endpoints will be the other consumer.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Reservation, ReservationLineItem, Dispute]),
  ],
  providers: [
    ReservationRepository,
    ReservationLineItemRepository,
    DisputeRepository,
    ReservationStateMachine,
    SlotLockService,
  ],
  exports: [
    ReservationRepository,
    ReservationLineItemRepository,
    DisputeRepository,
    ReservationStateMachine,
    SlotLockService,
  ],
})
export class ReservationsModule {}
