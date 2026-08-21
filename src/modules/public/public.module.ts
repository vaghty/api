import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { AvailabilityModule } from '../availability/availability.module';
import { PublicController } from './public.controller';
import { PublicConfigController } from './public-config.controller';
import { PublicService } from './public.service';
import { PublicCacheService } from './public-cache.service';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';

/**
 * The Phase 9 public module: three unauthenticated GET routes powering
 * vaghty.com/:username. Depends on ProvidersModule (ProviderRepository,
 * ProviderPhotoRepository, ServiceRepository — all already exported there)
 * and AvailabilityModule (AvailabilityService) rather than re-registering
 * any entity here, per docs/roadmap.md §C.6. PublicThrottlerGuard is listed
 * as a provider (not just imported) because it's referenced by class in
 * PublicController's @UseGuards() — Nest resolves that via this module's own
 * DI container, the same reason AuthModule lists OtpThrottlerGuard.
 */
@Module({
  imports: [ProvidersModule, AvailabilityModule, PlatformSettingsModule],
  controllers: [PublicController, PublicConfigController],
  providers: [PublicService, PublicCacheService, PublicThrottlerGuard],
  exports: [PublicCacheService],
})
export class PublicModule {}
