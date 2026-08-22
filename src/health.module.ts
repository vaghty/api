import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { QueueModule } from './modules/queue/queue.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { StorageModule } from './common/storage/storage.module';

/**
 * Liveness/readiness surface (docs/roadmap.md §G). Imports QueueModule
 * purely for QueueHealthIndicator (Redis + per-queue reachability) — the
 * Postgres check injects DataSource directly since @nestjs/typeorm's
 * TypeOrmCoreModule is @Global(), so no TypeOrmModule.forFeature is needed
 * here.
 */
@Module({
  // PaymentsModule for VandarTokenService: readiness reports how long the
  // gateway's refresh token has left, which is the one credential the app
  // cannot renew for itself once it lapses.
  // ReconciliationModule for how long since the books last provably agreed —
  // reported but never fatal, since a missed nightly check is an operator
  // alert rather than a reason to refuse traffic.
  // StorageModule for StorageHealthService: bucket reachability and
  // credential validity, which is fatal for readiness under an object-store
  // driver and not_applicable under local disk (D3-T08).
  imports: [QueueModule, PaymentsModule, ReconciliationModule, StorageModule],
  controllers: [HealthController],
})
export class HealthModule {}
