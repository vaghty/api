import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Reservation } from './entities/reservation.entity';
import { ReservationLineItem } from './entities/reservation-line-item.entity';
import { Dispute } from './entities/dispute.entity';
import { ReservationRepository } from './repositories/reservation.repository';
import { SettlementService } from './settlement.service';
import { SettlementRequestService } from './settlement-request.service';
import { SettlementRequestController } from './settlement-request.controller';
import { SettlementRequestRepository } from './repositories/settlement-request.repository';
import { SettlementRequest } from './entities/settlement-request.entity';
import { ReservationLineItemRepository } from './repositories/reservation-line-item.repository';
import { DisputeRepository } from './repositories/dispute.repository';
import { ReservationStateMachine } from './reservation-state.machine';
import { SlotLockService } from './slot-lock.service';
import { ReservationNotifier } from './reservation-notifier.service';
import { ReservationsService } from './reservations.service';
import { ReservationsController } from './reservations.controller';
import { WalkInController } from './walk-in.controller';
import { ProvidersModule } from '../providers/providers.module';
import { AvailabilityModule } from '../availability/availability.module';
import { QueueModule } from '../queue/queue.module';
import { PaymentsModule } from '../payments/payments.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { LedgerModule } from '../ledger/ledger.module';
import { WalletModule } from '../wallet/wallet.module';
import { AttributionModule } from '../attribution/attribution.module';
import { ClientsModule } from '../clients/clients.module';
import { CredibilityModule } from '../credibility/credibility.module';

/**
 * Owns the reservation lifecycle's tables: the reservation itself, its
 * service-selection snapshots, and client-filed disputes. Exports all three
 * repositories so payments/payouts/admin can depend on them without
 * re-registering these entities in their own forFeature.
 *
 * Also owns the two pieces of reservation-lifecycle machinery that don't
 * belong to any single table: `ReservationStateMachine` (the only place
 * `status` ever changes) and `SlotLockService` (the ephemeral Redis half of
 * the no-double-booking defense). Both are exported because the Phase 10
 * queue processors (hold-expiry, outcome-default) depend on them, alongside
 * Phase 11's own reservation endpoints (this module's ReservationsService).
 *
 * Phase 11 turns three previously one-directional edges
 * (Availability/Providers/Queue -> Reservations) into genuine two-way module
 * dependencies, since ReservationsService now calls back into all three
 * (AvailabilityService.validateSlot, ProviderRepository/ServiceRepository,
 * and the queue producers). Resolved with NestJS's sanctioned forwardRef()
 * on both sides of each edge — see those three modules' own imports.
 * NotificationsModule needs no forwardRef: it never imports
 * ReservationsModule, so this stays a one-directional edge (client data
 * needed for notifications is read off Reservation.client, an already-loaded
 * relation, never a separate ClientRepository call — see ClientsModule's own
 * header comment on why that matters).
 *
 * Phase 12 turns PaymentsModule into a fourth two-way edge: this module
 * already called PaymentsService.createSession (Phase 11); now
 * PaymentsService also calls back into ReservationsService.confirmPayment
 * (the shared "confirm routine", docs/roadmap.md §12.5) once a gateway
 * payment verifies, so ReservationsService is exported here and both sides
 * of the edge use forwardRef().
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Reservation,
      ReservationLineItem,
      Dispute,
      SettlementRequest,
    ]),
    forwardRef(() => ProvidersModule),
    forwardRef(() => AvailabilityModule),
    forwardRef(() => QueueModule),
    forwardRef(() => PaymentsModule),
    NotificationsModule,
    // The money layer a booking now touches at hold and confirm time.
    PlatformSettingsModule,
    LedgerModule,
    // Reading the client's credit balance, and spending it (full-coverage only).
    WalletModule,
    forwardRef(() => AttributionModule),
    forwardRef(() => ClientsModule),
    forwardRef(() => CredibilityModule),
  ],
  controllers: [
    ReservationsController,
    SettlementRequestController,
    WalkInController,
  ],
  providers: [
    ReservationRepository,
    SettlementService,
    SettlementRequestService,
    SettlementRequestRepository,
    ReservationLineItemRepository,
    DisputeRepository,
    ReservationStateMachine,
    SlotLockService,
    ReservationsService,
    ReservationNotifier,
  ],
  exports: [
    ReservationRepository,
    ReservationLineItemRepository,
    DisputeRepository,
    ReservationStateMachine,
    SlotLockService,
    ReservationsService,
    SettlementService,
    SettlementRequestService,
    SettlementRequestRepository,
  ],
})
export class ReservationsModule {}
