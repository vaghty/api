import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Admin } from './entities/admin.entity';
import { AdminRepository } from './repositories/admin.repository';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { MetricsService } from './metrics.service';
import { ProvidersModule } from '../providers/providers.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { PaymentsModule } from '../payments/payments.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PublicModule } from '../public/public.module';
import { QueueModule } from '../queue/queue.module';
import { ClientsModule } from '../clients/clients.module';
import { CredibilityModule } from '../credibility/credibility.module';
import { LedgerModule } from '../ledger/ledger.module';

/**
 * Owns the admins table (unchanged since Phase 2) plus, as of Phase 15, the
 * entire admin panel HTTP surface: provider approve/suspend, dispute
 * resolution, read-only reservation/payment oversight, and KPI metrics.
 * Every dependency below is consumed via another module's own exports —
 * ProviderRepository (Providers), ReservationRepository/DisputeRepository
 * (Reservations), PaymentRepository (Payments), NotificationsService
 * (Notifications), PublicCacheService (Public) — never by re-registering an
 * entity here (§C.6).
 *
 * Providers/Reservations/Payments/Notifications are wrapped in forwardRef():
 * all four already sit on the QueueModule-anchored cycle (Reservations <->
 * Providers/Availability/Queue/Payments, Notifications <-> Queue), and
 * QueueModule already imports AdminModule (see queue.module.ts, now also
 * forwardRef-wrapped on its side) — so AdminModule importing any of them
 * closes a real cycle back to QueueModule -> AdminModule. forwardRef() is
 * applied defensively on every such edge rather than relying on today's
 * precise app.module.ts import order to happen to resolve it safely (a
 * future reordering there must not silently break bootstrap).
 * PublicModule is the one deliberate exception: it sits outside that SCC
 * entirely (its own imports — Providers, Availability — never lead back to
 * AdminModule), so there is no cycle to defend against.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Admin]),
    forwardRef(() => ProvidersModule),
    forwardRef(() => ReservationsModule),
    forwardRef(() => PaymentsModule),
    forwardRef(() => NotificationsModule),
    PublicModule,
    // For EscrowReleaseProducer: resolving a dispute is what unblocks the
    // release the dispute itself was holding open.
    forwardRef(() => QueueModule),
    // D4-T11's fills. Each is consumed through the owning module's own
    // exports — ClientRepository, ClientCredibilityRepository, the two
    // ledger repositories — never by re-registering an entity here (§C.6).
    // forwardRef on the first two for the same defensive reason the four
    // above carry it: both sit on the QueueModule-anchored cycle. LedgerModule
    // does not — its imports lead nowhere back here.
    forwardRef(() => ClientsModule),
    forwardRef(() => CredibilityModule),
    LedgerModule,
  ],
  controllers: [AdminController],
  providers: [AdminRepository, AdminService, MetricsService],
  exports: [AdminRepository],
})
export class AdminModule {}
