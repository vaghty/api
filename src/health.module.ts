import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { QueueModule } from './modules/queue/queue.module';

/**
 * Liveness/readiness surface (docs/roadmap.md §G). Imports QueueModule
 * purely for QueueHealthIndicator (Redis + per-queue reachability) — the
 * Postgres check injects DataSource directly since @nestjs/typeorm's
 * TypeOrmCoreModule is @Global(), so no TypeOrmModule.forFeature is needed
 * here.
 */
@Module({
  imports: [QueueModule],
  controllers: [HealthController],
})
export class HealthModule {}
