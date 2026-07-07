import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Reservation } from './entities/reservation.entity';
import { ReservationLineItem } from './entities/reservation-line-item.entity';
import { Dispute } from './entities/dispute.entity';
import { ReservationRepository } from './repositories/reservation.repository';
import { ReservationLineItemRepository } from './repositories/reservation-line-item.repository';
import { DisputeRepository } from './repositories/dispute.repository';

/**
 * Owns the reservation lifecycle's tables: the reservation itself, its
 * service-selection snapshots, and client-filed disputes. Exports all three
 * repositories so payments/payouts/admin can depend on them without
 * re-registering these entities in their own forFeature.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Reservation, ReservationLineItem, Dispute]),
  ],
  providers: [
    ReservationRepository,
    ReservationLineItemRepository,
    DisputeRepository,
  ],
  exports: [
    ReservationRepository,
    ReservationLineItemRepository,
    DisputeRepository,
  ],
})
export class ReservationsModule {}
