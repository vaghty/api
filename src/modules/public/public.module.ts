import { Module, forwardRef } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { AvailabilityModule } from '../availability/availability.module';
import { PublicController } from './public.controller';
import { PublicConfigController } from './public-config.controller';
import { PublicService } from './public.service';
import { PublicCacheService } from './public-cache.service';
import { ProviderPreviewService } from './provider-preview.service';
import { ReviewsModule } from '../reviews/reviews.module';
import { PublicSearchController } from './public-search.controller';
import { SearchService } from './search.service';
import { VerticalsModule } from '../verticals/verticals.module';
import { VisibilityModule } from '../visibility/visibility.module';
import { CredibilityModule } from '../credibility/credibility.module';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';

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
  imports: [
    ProvidersModule,
    AvailabilityModule,
    PlatformSettingsModule,
    // The rating aggregate on a profile, and the public review list.
    forwardRef(() => ReviewsModule),
    // Discovery (D4-T09/T10). VerticalsModule supplies the taxonomy;
    // VisibilityModule supplies the ranker that interleaves paid placements
    // under the one-in-five density cap — never reimplemented here.
    VerticalsModule,
    VisibilityModule,
    // D6-T00a: an authenticated quote prices against the CALLER's own
    // credibility floor. Anonymous quotes never touch this.
    forwardRef(() => CredibilityModule),
  ],
  controllers: [
    PublicController,
    PublicConfigController,
    PublicSearchController,
  ],
  providers: [
    PublicService,
    SearchService,
    PublicCacheService,
    ProviderPreviewService,
    PublicThrottlerGuard,
    // Referenced by class in PublicController's @UseGuards on the quote route,
    // so it resolves through this module's container — same reason
    // PublicThrottlerGuard is listed rather than only imported.
    OptionalJwtAuthGuard,
  ],
  exports: [PublicCacheService],
})
export class PublicModule {}
