import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { QueueModule } from './modules/queue/queue.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';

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
  imports: [QueueModule, PaymentsModule, ReconciliationModule],
  controllers: [HealthController],
})
export class HealthModule {}
