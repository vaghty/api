import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Lead } from './entities/lead.entity';
import { LeadRepository } from './repositories/lead.repository';
import { LeadRateLimitService } from './lead-rate-limit.service';
import { LeadsService } from './leads.service';
import { LeadsController } from './leads.controller';
import { QueueModule } from '../queue/queue.module';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';

/**
 * Inbound leads from the marketing site (vaghty.com and its investor pitch).
 *
 * Two-way edge with QueueModule, resolved with forwardRef() on both sides, the
 * same pattern as NotificationsModule: LeadsService needs LeadsProducer to
 * enqueue, and LeadsProcessor needs LeadRepository to send. Exports the
 * repository so the processor can reach it without re-registering the entity
 * (§C.6: cross-module access only through the owning module's own exports).
 *
 * PublicThrottlerGuard is listed as a provider, not merely imported, because
 * LeadsController references it by class in @UseGuards — Nest resolves that
 * through this module's own container. Same reason PublicModule lists it.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Lead]), forwardRef(() => QueueModule)],
  controllers: [LeadsController],
  providers: [
    LeadRepository,
    LeadRateLimitService,
    LeadsService,
    PublicThrottlerGuard,
  ],
  exports: [LeadRepository],
})
export class LeadsModule {}
